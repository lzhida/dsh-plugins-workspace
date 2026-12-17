/**
 * dsh-llm-fallback 插件入口(0.7.0 起:路由组是唯一机制)。
 *
 * 职责:
 * - 导出 loader 依赖的 name / apply / inject / Config;
 * - apply() 内:
 *   1. 打印 `[dsh-llm-fallback] plugin loaded`(e2e 契约);
 *   2. 解析 config(loader 已把 settings 投影成普通值,直接读取);
 *   3. 注册 system-prompt section(对 agent 的路由组协议说明);
 *   4. 维护共享状态表:冷却表(cooldowns)/熔断表(breakers)/冷却来源表
 *      (cooldownSources,0.7.0 状态面板用)/可观测统计(usage + recent);
 *   5. 注册路由组适配器(0.7.0 起):每个组以独立 provider 暴露
 *      (provider id = 组名,唯一模型 id 也为组名),组内按成员顺序在
 *      单次请求内透明切换。切换事件写入 recent 环形缓冲、实际服务成员
 *      变化时广播 `llm/models-updated`(目录 badge 刷新)、冷却标记上报
 *      来源与到期时间(状态面板展示)。
 *   6. effect 卸载时一次性清理(usage 落盘 + 状态路由注销 + 适配器注销)。
 *
 * 0.7.0 破坏性变更:旧回退链(agent/request 只读监听、agent/request-error
 * 恢复监听、per-step 状态机、角色链、时间窗、轨迹事件、旧装配守卫)已整体
 * 移除——路由组是本插件唯一机制;存量 fallbackChains/roleChains/perTurn/
 * timeWindow 配置被宽松解析自然忽略。历史动机见 git log 与 0.6.x README。
 *
 * 局限性:
 * - 冷却表/熔断表/统计存于插件进程内存(统计按天落盘 DSH_HOME,重启恢复;
 *   冷却与熔断重启即清零,重启后首轮请求会重新验证全部成员);
 * - 组适配器的成员切换发生在流内,宿主 `llm/stream` waterfall 看到的始终
 *   是组 provider 的请求;切换过程只在插件日志与状态面板可见(无轨迹事件
 *   ——adapter 内拿不到 turn/step 上下文,format v4 读侧拒绝自创事件类型);
 * - 组内切换只发生在首个内容块产出之前;产出后的失败原样上抛(半截输出
 *   无法无损回滚)。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';

import { type ResolvedConfig, resolveConfig } from './config.ts';
import { type GroupRouteUsage, createGroupAdapter } from './groups.ts';
import {
  type SwitchEvent,
  type UsageStats,
  MAX_RECENT,
  buildUsageSnapshot,
  dayKeyOf,
  loadUsageFile,
  persistUsageFile,
  pruneUsage,
} from './observability.ts';
import { modelFallbackSection } from './protocol.ts';
import { type CooldownDuration } from './quota.ts';
import {
  type BreakerEntry,
  cooldownKey,
  purgeExpiredCooldowns,
} from './state.ts';

/** Cordis 插件名(loader 依赖);与 cordis.patch.yml 的 id 对齐。 */
export const name = 'dsh-llm-fallback';

/** 宿主 webServer 服务的最小类型面——状态面板路由用。
 *  只声明本插件用到的 register 契约(不引入额外依赖,类型面自持);
 *  真实实现由宿主在 `ctx.inject(['webServer'])` 就绪时提供,缺失则本插件
 *  不挂状态路由(静默降级,路由组本体不受影响)。 */
type StatusRoute = {
  kind: 'exact' | 'prefix';
  path: string;
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
};
type WebServerLike = {
  register(route: StatusRoute): () => void;
};

/** 依赖注入:
 * - `systemPrompt`:注册协议 section 需要等待 ctx.systemPrompt 就绪,否则
 *   cordis proxy 抛 "cannot get property systemPrompt without inject"。
 * - `llm`:路由组适配器经 `ctx.llm.registerAdapter` 为每个组注册独立提供商
 *   (provider id 与模型 id 均为自定义组名),并嵌套调用成员模型
 *   (`ctx.llm.stream`)与解析成员元数据(`ctx.llm.resolveModelInfo`)。 */
export const inject: string[] = ['systemPrompt', 'llm'];

/** 插件配置(原样入参;loader 投影成 GUI)。 */
export type FallbackConfigInput = unknown;

/** 统计落盘文件路径(DSH_HOME 优先,缺省 ~/.dsh)。 */
function usageFilePath(): string {
  const override = process.env.DSH_HOME;
  const home =
    override !== undefined && override.length > 0
      ? resolve(override)
      : join(homedir(), '.dsh');
  return join(home, 'dsh-llm-fallback-usage.json');
}

// ── 插件入口 ────────────────────────────────────────────────────────

/**
 * 插件入口。
 *
 * @param ctx - cordis 上下文
 * @param configInput - loader 投影后的用户配置;未配置时为 undefined → 全 default。
 */
export function apply(ctx: Context, configInput?: FallbackConfigInput): void {
  // e2e 契约:装载日志 `[name] ` 前缀格式,e2e 运行器按此结构化匹配。
  console.log(`[${name}] plugin loaded`);

  // 1. 解析配置;非法输入 → 报错但不抛(插件不阻塞宿主)。
  let resolved: ResolvedConfig;
  try {
    resolved = resolveConfig(configInput);
  } catch (err) {
    console.error(`[${name}] invalid config:`, err);
    return;
  }

  // 1a. Config 字段均为 volatile(设置面板可编辑,applies: 'live'),运行时
  //     收到的是 Volatile 引用。每次使用时重新解包+解析,让设置面板里的改动
  //     立即生效(无需重载插件);解析失败(用户在 UI 里存了非法值)时保留
  //     上一次成功值,绝不让监听器抛错。
  const current = (): ResolvedConfig => {
    try {
      resolved = resolveConfig(configInput);
    } catch {
      // 保留 last good
    }
    return resolved;
  };

  // 2. 注册 system-prompt section(总是注册;即便 disabled,section 仍告知 agent 协议存在)
  ctx.effect(() => {
    const disposeSection = ctx.systemPrompt.section(modelFallbackSection());
    return () => disposeSection();
  }, 'dsh-llm-fallback: protocol section');

  // 3. 失败成员冷却表(key = 'provider/model',value = 冷却到期毫秒时间戳)。
  //    跨请求/会话共享:白名单失败切走后,失败方在窗口内不再作为组内首选;
  //    过期条目在标记时惰性清理。cooldownEnabled=false 时表保持为空。
  const cooldowns = new Map<string, number>();

  // 3a. 连续失败熔断表(key = 'provider/model',value = { failures,
  //     probationUntil }):记录每个成员的连续失败次数与稳定观察期到期
  //     时刻,供冷却时长决策读出连败次数(窗口按 2^failures 递增)。
  //     cooldownBreakerEnabled=false 时表保持为空。
  const breakers = new Map<string, BreakerEntry>();

  // 3b. 冷却来源表(0.7.0 状态面板):key = cooldownKey,value =
  //     { source, untilMs }。记录最近一次冷却标记的决策来源(配额窗口 /
  //     报错重置时间 / retry-after 对齐 / 熔断递增)与到期时间,状态路由
  //     据此展示"预计重置时间";到过期时间一并惰性清理。
  const cooldownSources = new Map<
    string,
    { source: CooldownDuration['source']; untilMs: number }
  >();

  // 4. 可观测性:usage(按天 × 成员计数,内存累加、5s debounce 原子落盘,
  //    重启 load 恢复)+ recent(最近切换事件环形缓冲,仅内存)。
  const usage: UsageStats = loadUsageFile(usageFilePath());
  const recent: SwitchEvent[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const flushUsage = (): void => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    try {
      // 顺手清掉超过保留窗口的日期再写
      pruneUsage(usage, dayKeyOf(new Date()));
      persistUsageFile(usageFilePath(), usage);
    } catch (err) {
      console.warn(`[${name}] usage persist failed:`, err);
    }
  };
  const scheduleFlush = (): void => {
    if (flushTimer !== undefined) return;
    flushTimer = setTimeout(() => {
      flushTimer = undefined;
      flushUsage();
    }, 5_000);
    flushTimer.unref?.();
  };
  ctx.effect(() => {
    return () => {
      // 插件卸载:把内存里没落盘的计数冲掉(同步),并注销状态路由与组适配器。
      flushUsage();
      disposeStatusRoute?.();
      groupRegistration?.handle();
    };
  }, 'dsh-llm-fallback: usage flush + status route');

  // 5. 路由组:每个组以独立 provider 暴露(provider id = 组名,唯一模型 id
  //    也为组名),组内按配置顺序切换成员,同一会话粘住上次成功成员。
  //    全部动作在流式请求内完成,本层只做接线(注册/热更新/事件回收)。
  const groupRoutes = new Map<string, GroupRouteUsage>();
  // 组 → 最近一次广播过的服务成员(badge 变化去重,避免每次成功都刷目录)。
  const lastServing = new Map<string, string>();
  let groupRegistration:
    | {
        handle: ReturnType<typeof ctx.llm.registerAdapter>;
        providers: string[];
      }
    | undefined;

  /** 组内成员切换事件 → recent 环形缓冲(有界)。 */
  const onSwitch = (event: SwitchEvent): void => {
    recent.unshift(event);
    if (recent.length > MAX_RECENT) recent.length = MAX_RECENT;
  };

  /** 组实际服务成员变化 → 去重后广播 llm/models-updated(目录 badge 刷新)。 */
  const onServingChanged = (group: string, member: string): void => {
    if (lastServing.get(group) === member) return;
    lastServing.set(group, member);
    try {
      ctx.emit('llm/models-updated', group);
    } catch (err) {
      console.warn(`[${name}] models-updated emit failed:`, err);
    }
  };

  /** 成员冷却标记 → 来源表(状态面板展示冷却来源与预计重置时间)。 */
  const onCooldownMarked = (
    route: string,
    untilMs: number,
    source: CooldownDuration['source'],
  ): void => {
    cooldownSources.set(route, { source, untilMs });
  };

  const syncGroupAdapter = (): void => {
    const cfg = current();
    const nextProviders = cfg.enabled
      ? cfg.groups.map((group) => group.name)
      : [];
    const previousProviders = groupRegistration?.providers ?? [];
    const affected = new Set([...previousProviders, ...nextProviders]);
    try {
      if (nextProviders.length === 0) {
        if (groupRegistration !== undefined) {
          groupRegistration.handle();
          groupRegistration = undefined;
        }
      } else if (groupRegistration === undefined) {
        const adapter = createGroupAdapter({
          getConfig: current,
          llm: {
            stream: (options) => ctx.llm.stream(options),
            resolveModelInfo: (provider, model, signal) =>
              ctx.llm.resolveModelInfo(provider, model, signal),
          },
          cooldowns,
          breakers,
          usage,
          scheduleFlush,
          routes: groupRoutes,
          onSwitch,
          onServingChanged,
          onCooldownMarked,
        });
        groupRegistration = {
          handle: ctx.llm.registerAdapter(nextProviders, adapter),
          providers: nextProviders,
        };
      } else if (
        groupRegistration.providers.length !== nextProviders.length ||
        groupRegistration.providers.some(
          (provider, index) => provider !== nextProviders[index],
        )
      ) {
        groupRegistration.handle.replace(nextProviders);
        groupRegistration.providers = nextProviders;
      }
    } catch (err) {
      console.error(`[${name}] route group adapter registration failed:`, err);
    }
    // 旧组提供商与新组提供商都通知刷新:移除的 provider 需要从目录消失,
    // 新增/展示元数据变化的 provider 需要重新拉取模型目录。
    for (const provider of affected) {
      ctx.emit('llm/models-updated', provider);
    }
  };
  syncGroupAdapter();
  ctx.effect(() => {
    // 本插件 devDependencies 不含 @deepseek-ai/cordis-plugin-loader(该事件
    // 声明在其 Events 合并里),这里用局部类型断言接入;事件仅派发给本插件
    // 自己的 fiber,配置保存后触发 → 按新配置注册/释放组适配器。
    const dispose = (
      ctx.on as unknown as (event: string, listener: () => void) => () => void
    )('loader/volatile-update', () => {
      syncGroupAdapter();
    });
    return () => dispose();
  }, 'dsh-llm-fallback: route group adapter');

  // 6. 状态路由(可选能力):webServer 缺失时子 fiber PENDING、静默无路由,
  //    主插件与路由组本体不受影响。payload:
  //    - usage 快照(今日合计/按成员明细/最近切换事件);
  //    - cooldowns:当前冷却表(带决策来源,供面板展示"预计重置时间");
  //    - groups:组与成员配置快照(含 maxTokens 覆盖与冷却状态);
  //    - groupRoutes:会话 → 最近实际服务成员(含粘性 seq:累计切换请求数)。
  let disposeStatusRoute: (() => void) | undefined;
  ctx.inject(['webServer'], (webCtx: Context) => {
    // 回调签名按 inject 契约收 Context;webServer 形状经上方 WebServerLike
    // 类型断言接入(真实契约见宿主 dsh-host-webserver 的合并声明)。
    const server = (webCtx as Context & { webServer: WebServerLike }).webServer;
    disposeStatusRoute = server.register({
      kind: 'prefix',
      path: '/dsh-llm-fallback',
      handler: (req, res) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (url.pathname !== '/dsh-llm-fallback/status') {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: false,
              error: { code: 'NOT_FOUND', message: 'unknown path' },
            }),
          );
          return;
        }
        const today = dayKeyOf(new Date());
        const snapshot = buildUsageSnapshot(usage, today, recent);
        const nowMs = Date.now();
        purgeExpiredCooldowns(cooldowns, nowMs);
        // 冷却来源表随冷却表一并惰性清理。
        for (const [route, meta] of cooldownSources) {
          if (meta.untilMs <= nowMs) cooldownSources.delete(route);
        }
        const cooldownView = [...cooldowns.entries()].map(([route, until]) => ({
          route,
          untilMs: until,
          ...(cooldownSources.get(route) !== undefined
            ? { source: cooldownSources.get(route)?.source }
            : {}),
        }));
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(
          JSON.stringify({
            ok: true,
            value: {
              ...snapshot,
              cooldowns: cooldownView,
              groups: current().groups.map((group) => ({
                name: group.name,
                provider: group.name,
                model: group.name,
                displayName: group.displayName ?? group.name,
                description: group.description,
                members: group.members.map((member) => ({
                  provider: member.provider,
                  model: member.model,
                  reasoningEffort: member.reasoningEffort,
                  maxTokens: member.maxTokens,
                  cooling: (cooldowns.get(cooldownKey(member)) ?? 0) > nowMs,
                })),
              })),
              groupRoutes: [...groupRoutes.entries()].map(
                ([sessionId, route]) => ({ sessionId, ...route }),
              ),
            },
          }),
        );
      },
    });
  });
}

// re-export 供测试使用
// 注意:`Config` 必须 re-export 出来——dsh 加载器通过 `plugin.Config` 读 schemastery schema
// 生成 settings UI 的 settings 表单(`dsh-app-boot` 的 `collectConfigSchemas`)。
// 不 re-export 会让 status 变成 "absent" / configRef = "#/$defs/unknownConfig",设置面板不渲染字段。
export { resolveConfig, Config } from './config.ts';
export type { BreakerEntry, Candidate } from './state.ts';
export {
  advanceBreaker,
  breakerFailures,
  cooldownKey,
  isCoolingDown,
  isFailureRetryable,
  markCooldown,
  purgeExpiredBreakers,
  purgeExpiredCooldowns,
} from './state.ts';
