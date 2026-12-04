/**
 * dsh-vitepress 插件入口（Host 插件行）。
 *
 * 系列全景（10 卡）：
 *   卡1 骨架 + 检测纯函数 → 卡2 store + 项目工具 → 卡3 监听 + 进程（本卡）
 *   → 卡4 引导 + 面板 → 扩1 会话结束钩子 → 扩2 官方能力对齐
 *   → 补A 构建闸门 → 补B 骨架导航 → 扩3 知识桥接 → 卡5 e2e 收口。
 *
 * 工具数口径（四处登记保持一致，卡5 再收录第五处仓库级用户文档）：
 *   - 卡1：0 个工具——只落包骨架与检测纯函数；
 *   - 卡2：3 个工具——vitepress_project_add / remove / list；
 *   - 卡3：+1（vitepress_serve）= 4 个工具；
 *   - 卡4：+2（vitepress_detect / vitepress_init）= 6 个工具；
 *   - 补A：+1（vitepress_build）= **7 个工具**；
 *   - 扩3：+2（vitepress_wiki_search / vitepress_wiki_read）= **9（终态）**。
 *   四处登记（本注释、README.md、docs/bundle-architecture.md、契约测试
 *   src/index.test.ts）保持同步，卡5 再补 docs/plugins/dsh-vitepress/index.md
 *   这第五处。
 *
 * 命令数独立登记：卡4 注册 2 条面向人的斜杠命令（vitepress-theme /
 * vitepress-i18n），**不计入 TOOL_COUNT**；扩 1 追加第 3 条
 * `vitepress-update-docs`（手动更新，与自动钩子共用管线）。
 *
 * 面板数据通道：host 半区经 `webServer.register` 暴露 4 条路由
 * （workspaces / state / settings / serve），client 半区经同源 fetch 消费。
 * `webServer` 走**惰性注入**（`ctx.inject(['webServer'], …)`，不进行级
 * inject）：webServer 缺席时子 fiber 保持 PENDING，插件照常可用（九个工具 +
 * 引导 + 命令都在），只是面板拿不到数据；`workspaceRegistry` 在**每次请求
 * 时**软取（它的提供方初始化是 async，apply 期取值会拿到 undefined）。
 *
 * 副作用纪律：一切副作用（事件监听、定时器、子进程、监听器）都必须经
 * ctx.effect 登记，其返回的清理函数由 cordis 在插件卸载时调用。本卡起有两类
 * 长生命周期资源——配置面监听器与 vitepress 子进程树——清理函数返回 Promise，
 * cordis 会 await，确保卸载时进程真的退出（不留孤儿 vitepress）。
 *
 * @module dsh-vitepress
 */
import type { Context } from '@deepseek-ai/cordis';

import {
  createProjectTools,
  PROJECT_TOOL_NAMES,
  type WorkspaceFace,
} from './tools/project-tools.ts';
import { createServeTool, SERVE_TOOL } from './tools/serve-tool.ts';
import { createDetectTool, DETECT_TOOL } from './tools/detect-tool.ts';
import { createInitTool, INIT_TOOL } from './tools/init-tool.ts';
import { createBuildTool, BUILD_TOOL } from './tools/build-tool.ts';
import {
  createWikiReadTool,
  createWikiSearchTool,
  WIKI_READ_TOOL,
  WIKI_SEARCH_TOOL,
} from './tools/wiki-tools.ts';
import { createBuildManager } from './build-process.ts';
import { createKnowledgeService } from './knowledge/service.ts';
import { registerKnowledgeContext } from './knowledge/context.ts';
import { registerGuideSection } from './prompt/section.ts';
import { registerCommands } from './commands/index.ts';
import { askUser, getUserQuestions } from './commands/ask.ts';
import { createNodeGitRunner } from './autoupdate/changes.ts';
import { createUpdateDelivery } from './autoupdate/delivery.ts';
import type { SubagentFace } from './autoupdate/delivery.ts';
import {
  createAutoUpdateHook,
  type AskFn,
  type DisposedSessionFace,
} from './autoupdate/hook.ts';
import { registerPanelRoutes } from './host/panel-routes.ts';
import { createServeManager } from './process.ts';
import {
  createConfigSurfaceWatcher,
  type ConfigSurfaceWatcher,
  type ConfigWatchTarget,
} from './watcher.ts';
import {
  listProjectsByWorkspace,
  loadWorkspaceUnit,
  resolveConfigDir,
  type VitePressProject,
} from './store.ts';

export { detectVitePressProject, parseVitepressScript } from './detect.ts';
export type {
  DetectConfidence,
  DetectFs,
  DetectHints,
  DetectResult,
  DetectSignal,
  ProjectKind,
} from './detect.ts';
export {
  codeDefaults,
  listProjectsByWorkspace,
  loadWorkspaceUnit,
  resolveConfigDir,
  resolveDshHomeDir,
  resolveSettings,
  resolveUnitPath,
  workspaceUnitFileName,
} from './store.ts';
export type {
  CustomContext,
  KnowledgeConfig,
  ProbedState,
  ProjectMode,
  VitePressProject,
  WorkspaceProjectsGroup,
  WorkspaceSettings,
  WorkspaceUnit,
  WorkspaceUnitDocument,
} from './store.ts';
export { PROJECT_TOOL_NAMES } from './tools/project-tools.ts';
export { SERVE_TOOL } from './tools/serve-tool.ts';
export { DETECT_TOOL, createDetectTool } from './tools/detect-tool.ts';
export {
  INIT_TOOL,
  INIT_CONFIG_FILE,
  INIT_SCRIPT_BUILD,
  INIT_SCRIPT_DEV,
  INIT_SCRIPT_PREVIEW,
  createInitTool,
} from './tools/init-tool.ts';
export {
  COMMAND_I18N,
  COMMAND_NAMES,
  COMMAND_THEME,
  COMMAND_UPDATE_DOCS,
  registerCommands,
} from './commands/index.ts';
export { UPDATE_DOCS_COMMAND } from './commands/update-command.ts';
export {
  AUTO_UPDATE_ALLOW_OPTION,
  AUTO_UPDATE_CONFIRM_ID,
  AUTO_UPDATE_CONFIRM_QUESTION,
  AUTO_UPDATE_DENY_OPTION,
  AUTO_UPDATE_MIN_INTERVAL_MS,
  createAutoUpdateHook,
} from './autoupdate/hook.ts';
export type {
  AskResult,
  AutoUpdateHook,
  AutoUpdateHookDeps,
  DisposedSessionFace,
} from './autoupdate/hook.ts';
export {
  createNodeGitRunner,
  collectSessionChanges,
  GIT_STATUS_ARGS,
  parsePorcelainStatus,
} from './autoupdate/changes.ts';
export type {
  GitCommandResult,
  GitRunner,
  SessionChangeSet,
} from './autoupdate/changes.ts';
export { createUpdateDelivery } from './autoupdate/delivery.ts';
export type {
  DeliveryOutcome,
  DeliveryRequest,
  SubagentFace,
} from './autoupdate/delivery.ts';
export { buildUpdatePrompt } from './autoupdate/prompt.ts';
export {
  PANEL_ROUTE_PREFIX,
  PANEL_SERVE_ROUTE,
  PANEL_SETTINGS_ROUTE,
  PANEL_STATE_ROUTE,
  PANEL_WORKSPACES_ROUTE,
  parseServeCommand,
  parseSettingsPatch,
  registerPanelRoutes,
  toPanelState,
} from './host/panel-routes.ts';
export type {
  PanelKnowledge,
  PanelProject,
  PanelServeCommand,
  PanelSettingsPatch,
  PanelState,
  PanelWorkspace,
  PanelWorkspacesResponse,
} from './host/panel-routes.ts';
export {
  SECTION_NAME,
  SECTION_ORDER,
  SECTION_TEXT,
  registerGuideSection,
} from './prompt/section.ts';
export {
  buildServeArgs,
  createServeManager,
  DEV_BASE_PORT,
  PREVIEW_BASE_PORT,
  resolveVitepressEntry,
} from './process.ts';
export type { ServeHandle, ServeManager } from './process.ts';
export {
  collectConfigSurface,
  CONFIG_CHANGED_NOTICE,
  createConfigSurfaceWatcher,
  diffSnapshots,
  isConfigSurfacePath,
} from './watcher.ts';
export type {
  ConfigSurfaceSnapshot,
  ConfigSurfaceWatcher,
  ConfigWatchTarget,
} from './watcher.ts';

/** 插件标识（必须与 cordis.patch.yml 的插件行 id 一致）。 */
export const name = 'dsh-vitepress';

/**
 * 本卡注册的工具数（见文件头工具数口径）。
 *
 * 契约测试与 README 登记同一常量，避免数字漂移。
 */
export const TOOL_COUNT = 9;

/**
 * 依赖注入：宿主工具注册面 + system-prompt 引导面。
 *
 * 卡2 起工具面真正落地，必须等 ctx.tools 就绪。`workspaceRegistry` **不**
 * 进 inject——它在工具调用时软取（缺失时工具返回明确错误），硬注入会让
 * 插件在无工作区注册表的宿主形态下整个停摆，连检测纯函数都不可用。
 *
 * 卡4 追加 `systemPrompt`：引导 section 需要它（卡面「inject
 * @deepseek-ai/dsh-system-prompt 注册引导 section」）。这条依赖**不增加**
 * 不可用风险——宿主 `tools` 服务自身就 `inject: ['systemPrompt']`
 * （`packages/core/tools/src/index.ts:790`），而本插件已经硬注入 `tools`，
 * 两者必然同时就绪。
 */
export const inject: string[] = ['tools', 'systemPrompt'];

/**
 * 收集已登记的项目，转成监听目标。
 *
 * 监听只覆盖 `enabled` 为 true 的工作区——这是「全局开关默认 false，配置页
 * 开启才激活监听」的落点：插件加载后默认零监听零进程。
 *
 * 监听是**插件级**行为（`apply` 没有会话上下文），因此覆盖全部已登记工作区，
 * 而不是「当前会话所属工作区」。这符合卡面把 `enabled` 描述为全局开关的
 * 语义；`vitepress_serve` 才是按会话工作区裁剪的。
 *
 * @param configDir 配置目录。
 * @param warn 告警出口。
 * @param knownWorkspaceIds 当前存活的工作区 id 集合（用于标记 orphan 残留）。
 * @returns 需要监听的项目目标（可能为空）。
 */
async function collectWatchTargets(
  configDir: string,
  warn: (message: string) => void,
  knownWorkspaceIds?: ReadonlySet<string>,
): Promise<ConfigWatchTarget[]> {
  const groups = await listProjectsByWorkspace(
    configDir,
    knownWorkspaceIds,
    warn,
  );
  const targets: ConfigWatchTarget[] = [];
  for (const group of groups) {
    // 工作区已不存在的残留单元不监听：它的 root 可能已被删除或复用。
    if (group.orphan) continue;
    let enabled: boolean;
    try {
      const unit = await loadWorkspaceUnit(configDir, group.workspaceId, warn);
      enabled = unit.enabled;
    } catch {
      continue;
    }
    if (!enabled) continue;
    for (const project of group.projects as VitePressProject[]) {
      targets.push({ root: project.root, docsRoot: project.docsRoot });
    }
  }
  return targets;
}

/**
 * 插件装配。
 *
 * 九类副作用分别登记：
 *  1. 九个工具注册（含 serve / detect / init / build / wiki_search / wiki_read）；
 *  2. 引导 section 的清理；
 *  3. 斜杠命令的清理；
 *  4. 面板数据路由的清理（惰性注入子 fiber 内登记，webServer 缺席时不产生）；
 *  5. 进程管理器的清理（卸载时 await 整树 kill）；
 *  6. 会话结束自动更新钩子的清理（扩 1；`autoUpdate.enabled` 缺省 false，
 *     钩子装上了也零动作）；
 *  7. 配置面监听器的清理（仅 enabled 的工作区才真正启动监听）；
 *  8. 构建管理器的清理（补A；卸载时 await 终止在跑的构建进程树）；
 *  9. 知识桥接的清理（扩 3；`knowledge.enabled` 缺省 false，关闭时零 watcher）。
 *
 * @param ctx cordis 上下文（tools 已就绪）。
 */
export function apply(ctx: Context): void {
  console.log(`[${name}] plugin loaded (${TOOL_COUNT} tools)`);

  const configDir = (): string => resolveConfigDir();
  const warn = (message: string): void => {
    console.warn(`[${name}] ${message}`);
  };

  // 进程管理器在整个插件生命周期内共享一份（serve 工具与卸载清理都指向它）。
  const manager = createServeManager({ warn });
  // 构建管理器同理：一次性构建的子进程登记在这里，卸载时整树 kill。
  const buildManager = createBuildManager();
  // 知识桥接服务（扩 3）：wiki 工具与注入上下文共享同一份（同一索引缓存）。
  // 总闸缺省 false → 服务不建 watcher、getIndex 返 null、注入空串。
  const knowledgeService = createKnowledgeService({ configDir, warn });

  ctx.effect(() => {
    const disposers = [
      ...createProjectTools(ctx, { warn }).map((tool) =>
        ctx.tools.register(tool),
      ),
      ctx.tools.register(createServeTool(ctx, manager, { warn })),
      ctx.tools.register(createDetectTool(ctx, { warn })),
      ctx.tools.register(createInitTool(ctx, { warn })),
      ctx.tools.register(createBuildTool(ctx, { warn, manager: buildManager })),
      ctx.tools.register(
        createWikiSearchTool(ctx, { knowledge: knowledgeService }),
      ),
      ctx.tools.register(createWikiReadTool(ctx, {})),
    ];
    console.log(
      `[${name}] registered ${disposers.length} tools: ${[
        ...PROJECT_TOOL_NAMES,
        SERVE_TOOL,
        DETECT_TOOL,
        INIT_TOOL,
        BUILD_TOOL,
        WIKI_SEARCH_TOOL,
        WIKI_READ_TOOL,
      ].join(', ')}`,
    );
    return () => {
      for (const dispose of disposers) dispose();
    };
  });

  // 知识桥接（扩 3）：md watcher + 上下文注入的生命周期。
  // 总闸缺省 false → `start()` 不为任何工作区建 watcher，除一个 systemPrompt
  // 上下文注册外零常驻副作用（该注册的 text 在关闭时恒为空串）。面板改开关后
  // 由 `knowledgeReload()` 就地重启：`start()` 内部先 `stop()`，天然幂等。
  let knowledgeContext: (() => void) | null = null;
  const knowledgeReload = async (): Promise<void> => {
    // 重启 watcher 与索引；注入上下文有 30s TTL 缓存，会在下次装配时自然刷新。
    await knowledgeService.start();
  };
  ctx.effect(() => {
    knowledgeContext = registerKnowledgeContext(ctx, {
      configDir,
      warn,
      knowledge: knowledgeService,
    });
    void knowledgeService.start().catch((error: unknown) => {
      warn(
        `知识桥接启动失败：${error instanceof Error ? error.message : String(error)}`,
      );
    });
    return async () => {
      knowledgeContext?.();
      knowledgeContext = null;
      await knowledgeService.stop();
    };
  });

  // 构建子进程清理：插件卸载时终止所有仍在跑的构建进程树，不留孤儿。
  ctx.effect(() => {
    return async () => {
      await buildManager.stopAll();
    };
  });

  // 引导 section：直读 ctx.systemPrompt（插件已 inject 该依赖），缺失时跳过（工具面仍可用）。
  ctx.effect(() => {
    const dispose = registerGuideSection(ctx, warn);
    return () => {
      dispose?.();
    };
  });

  // 命令面：面向人的斜杠命令，与工具面独立（命令数不计入 TOOL_COUNT）。
  ctx.effect(() => {
    const disposers = registerCommands(ctx, warn, { configDir, warn });
    return () => {
      for (const dispose of disposers) dispose();
    };
  });

  // 面板数据通道（host 半区）：webServer 走**惰性注入**——`ctx.inject` 的子
  // fiber 在服务就绪时才触发回调；webServer 缺席时子 fiber 保持 PENDING，
  // 插件其余能力（七个工具 / 引导 / 命令）照常可用，面板只是没有路由。
  //
  // 为什么不用行级 inject：inject 是硬依赖，服务缺失会让本插件整条 fiber
  // INACTIVE、`apply` 根本不执行（七个工具会一起消失）。
  // 为什么不用 apply 期软取：`ctx.get` 只返回提供方 fiber 已 ACTIVE 的服务，
  // webServer 稍晚就绪就永远拿不到路由——惰性注入等的就是那一刻。
  ctx.inject(['webServer'], (webCtx: Context) => {
    webCtx.effect(() => {
      const disposers = registerPanelRoutes(webCtx, warn, {
        manager,
        configDir,
        onKnowledgeChanged: knowledgeReload,
      });
      return () => {
        for (const dispose of disposers) dispose();
      };
    });
  });

  // 会话结束自动更新（扩 1）。默认**关**：`autoUpdate.enabled` 缺省 false，
  // 钩子读到配置即返回，因此**零子进程**、也不碰 git。
  // 唯一常驻的代价是一个 `session/disposed` 监听器——它是这个能力的入口本身，
  // 插件加载后不注册它就无从触发；监听器内部只做「读配置 → 判断 → 返回」。
  //
  // 事件名 `session/disposed` 由 `@deepseek-ai/dsh-session` 声明、经 cordis
  // 的 `Events` 声明合并注入 `ctx.on` 的类型。本插件**不**把该包写进
  // devDependencies——为一个类型导入改 lockfile 不值得（仓库纪律：lock 文件
  // 不经明确授权不动），因此这里按结构面调用：签名见
  // `packages/core/session/src/index.ts:60`
  // `'session/disposed'(this: Scoped<Session>, session: Session): void`，
  // 我们只取 `id` 与 `header.cwd` 这两个字段。代价是宿主改签名时不会在
  // typecheck 阶段报错，改由钩子内的显式字段检查兜底（缺 id/cwd 直接返回）。
  ctx.effect(() => {
    const hook = createAutoUpdateHook({
      configDir: configDir(),
      workspaces: () => resolveWorkspaceFace(ctx),
      git: createNodeGitRunner(),
      deliver: createUpdateDelivery({
        // 取值函数而非对象：`subagents` 是 async provider，apply 期可能还没就绪。
        subagents: () => resolveSubagents(ctx),
        warn,
      }),
      // 自动钩子**不传 agent**：`session/disposed` 时刻原会话的 agent 已死，
      // 传它必撞 `CALLER_NOT_LIVE`；不传走全局 waterfall，用户能看到与工具
      // 弹卡一致的确认界面。
      ask: createAskFn(ctx),
      warn,
    });
    const onEvent = (
      ctx as unknown as {
        on(
          name: string,
          listener: (session: DisposedSessionFace) => void,
        ): () => void;
      }
    ).on.bind(ctx);
    const dispose = onEvent('session/disposed', (session) => {
      // 事件监听器必须自己吞掉异常：宿主只做 contain + log，抛出会让
      // 一次文档更新失败污染会话收尾日志。
      void hook.handleSessionDisposed(session).catch((error: unknown) => {
        warn(
          `自动更新钩子异常：${error instanceof Error ? error.message : String(error)}`,
        );
      });
    });
    console.log(`[${name}] auto-update hook armed (enabled=false by default)`);
    return () => {
      dispose();
    };
  });

  // 子进程清理：卸载时 await 整树 kill 完成再返回，不留孤儿 vitepress。
  ctx.effect(() => {
    return async () => {
      await manager.stopAll();
    };
  });

  // 配置面监听：默认零监听（enabled 缺省 false）。
  ctx.effect(() => {
    const watcher: ConfigSurfaceWatcher = createConfigSurfaceWatcher({
      notice: (message, detail) => {
        console.warn(
          `[${name}] ${message}（${detail.root}: ${detail.changed.join(', ')}）`,
        );
      },
      fsWatch: createFsWatch(ctx),
    });

    // ⚠️ 卸载竞态：collectWatchTargets 是异步的，若在它 await 期间插件被卸载，
    // stop() 会命中 `if (!running) return`（此时还没 start），随后异步体继续
    // 跑到 start() 起监听——再也没人 stop 它。用 disposed 标志在 await 之后
    // 拦一道，并把 start 的 promise 交给 cleanup 一起 await。
    let disposed = false;
    const started = (async (): Promise<void> => {
      try {
        const targets = await collectWatchTargets(
          configDir(),
          warn,
          collectKnownWorkspaceIds(ctx),
        );
        if (disposed || targets.length === 0) return;
        await watcher.start(targets);
      } catch (error) {
        warn(
          `配置面监听启动失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();

    return async () => {
      disposed = true;
      // 先等启动流程落定，再 stop：否则 start 可能晚于 stop 执行。
      await started;
      await watcher.stop();
    };
  });
}

/**
 * 软取工作区注册表（**每次调用重新取**）。
 *
 * `workspaceRegistry` 是 async provider：`apply` 期取值会拿到 undefined 并永久
 * 留住它。自动更新钩子在每次 `session/disposed` 时调用本函数。
 *
 * @param ctx cordis 上下文。
 * @returns 工作区注册表面；不可用时 undefined。
 */
function resolveWorkspaceFace(ctx: Context): WorkspaceFace | undefined {
  const service = (ctx as { get?: (key: string) => unknown }).get?.(
    'workspaceRegistry',
  );
  if (
    service === undefined ||
    typeof (service as WorkspaceFace).resolveByPath !== 'function'
  ) {
    return undefined;
  }
  return service as WorkspaceFace;
}

/**
 * 软取子代理运行时面。
 *
 * `ctx.subagents` 只在手动命令路径上真被用到（自动钩子拿不到活体父 agent），
 * 但执行体构造时需要它，故仍按软取给出——缺了就是「没有子代理服务」，
 * 投递降级为待办标记，不是错误。
 *
 * @param ctx cordis 上下文。
 * @returns 子代理面；不可用时 undefined。
 */
function resolveSubagents(ctx: Context): SubagentFace | undefined {
  const service = (ctx as { get?: (key: string) => unknown }).get?.(
    'subagents',
  );
  if (
    service === undefined ||
    typeof (service as SubagentFace).start !== 'function'
  ) {
    return undefined;
  }
  return service as SubagentFace;
}

/**
 * 把宿主的 `userQuestions` 适配成钩子要的 `AskFn`。
 *
 * 钩子不直接依赖 cordis Context，单测才好塞假问答；这层适配放这里，
 * 顺手把「服务缺席」与「用户取消」都归一成不算同意。
 *
 * @param ctx cordis 上下文。
 * @returns 确认问答回调。
 */
function createAskFn(ctx: Context): AskFn {
  return async (request) => {
    if (getUserQuestions(ctx) === undefined) {
      return {
        kind: 'unavailable',
        reason: '宿主没有提供 userQuestions 服务（无前台交互面）。',
      };
    }
    return askUser(ctx, request.id, request.question, request.options);
  };
}

/**
 * 取当前存活的工作区 id 集合（用于把残留配置单元标记为 orphan）。
 *
 * `workspaceRegistry` 同样走软取且**每次调用重新取**：它是 async provider，
 * 在 init 完成前 `ctx.get` 返回 undefined。取不到时返回 `undefined`（而不是
 * 空集合）——空集合会把所有单元都误判成 orphan。
 *
 * @param ctx cordis 上下文。
 * @returns 工作区 id 集合；服务不可用时为 undefined。
 */
function collectKnownWorkspaceIds(ctx: Context): Set<string> | undefined {
  const registry = (ctx as { get?: (key: string) => unknown }).get?.(
    'workspaceRegistry',
  ) as { list?: () => Array<{ id?: string }> } | undefined;
  if (registry === undefined || typeof registry.list !== 'function') {
    return undefined;
  }
  try {
    const ids = new Set<string>();
    for (const workspace of registry.list()) {
      if (typeof workspace.id === 'string') ids.add(workspace.id);
    }
    return ids;
  } catch {
    return undefined;
  }
}

/**
 * 构造 `ctx.fs.watch` 的软取封装。
 *
 * `fs` **不进 `inject`**：硬注入会让插件在没有该服务的宿主形态下整个停摆
 * （fiber INACTIVE、apply 不执行），而监听只是可选增强。也**不在 `apply`
 * 期捕获**：`fs` 若是 async provider（`[Service.init]`），初始化完成前
 * `ctx.get` 返回 undefined，早捕获会永久留住 undefined 且永不自愈。
 *
 * 返回的封装每次调用都重新软取，取不到或 provider 不支持 watch 就抛错——
 * 由 `createConfigSurfaceWatcher` 捕获后降级为轮询。
 *
 * @param ctx cordis 上下文。
 * @returns 供监听器使用的 fsWatch 实现。
 */
function createFsWatch(
  ctx: Context,
): (
  dir: string,
  changed: () => void,
  signal: AbortSignal,
) => Promise<() => Promise<void>> {
  return async (dir, changed, signal) => {
    const fs = (ctx as { get?: (key: string) => unknown }).get?.('fs') as
      | {
          resolve(path: string): Promise<unknown>;
          watch(
            target: unknown,
            changed: (error?: Error) => void,
            signal: AbortSignal,
          ): Promise<() => Promise<void>>;
        }
      | undefined;
    if (fs === undefined) {
      throw new Error('fs service unavailable');
    }
    const target = await fs.resolve(dir);
    return fs.watch(target, changed, signal);
  };
}
