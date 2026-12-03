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
 *   - 卡4（本卡）：+2（vitepress_detect / vitepress_init）= **6 个工具**；
 *   - 补A：+1（vitepress_build）= 7；
 *   - 扩3：+2（vitepress_wiki_search / vitepress_wiki_read）= **9（终态）**。
 *   TODO(补A)：本卡 TOOL_COUNT = 6，补A 落地 vitepress_build 时同步改为 7；
 *   扩3 落地两个检索工具时改为 9。四处登记（本注释、README.md、
 *   docs/bundle-architecture.md、契约测试 src/index.test.ts）必须同步，
 *   卡5 再补 docs/plugins/dsh-vitepress/index.md 这第五处。
 *
 * 命令数独立登记：卡4 注册 2 条面向人的斜杠命令（vitepress-theme /
 * vitepress-i18n），**不计入 TOOL_COUNT**。
 *
 * 面板数据通道：host 半区经 `webServer.register` 暴露 4 条路由
 * （workspaces / state / settings / serve），client 半区经同源 fetch 消费。
 * `webServer` 走**惰性注入**（`ctx.inject(['webServer'], …)`，不进行级
 * inject）：webServer 缺席时子 fiber 保持 PENDING，插件照常可用（六个工具 +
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
} from './tools/project-tools.ts';
import { createServeTool, SERVE_TOOL } from './tools/serve-tool.ts';
import { createDetectTool, DETECT_TOOL } from './tools/detect-tool.ts';
import { createInitTool, INIT_TOOL } from './tools/init-tool.ts';
import { registerGuideSection } from './prompt/section.ts';
import { registerCommands } from './commands/index.ts';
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
  registerCommands,
} from './commands/index.ts';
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
export const TOOL_COUNT = 6;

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
 * 六类副作用分别登记：
 *  1. 六个工具注册（含 serve / detect / init）；
 *  2. 引导 section 的清理；
 *  3. 斜杠命令的清理；
 *  4. 面板数据路由的清理（惰性注入子 fiber 内登记，webServer 缺席时不产生）；
 *  5. 进程管理器的清理（卸载时 await 整树 kill）；
 *  6. 配置面监听器的清理（仅 enabled 的工作区才真正启动监听）。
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

  ctx.effect(() => {
    const disposers = [
      ...createProjectTools(ctx, { warn }).map((tool) =>
        ctx.tools.register(tool),
      ),
      ctx.tools.register(createServeTool(ctx, manager, { warn })),
      ctx.tools.register(createDetectTool(ctx, { warn })),
      ctx.tools.register(createInitTool(ctx, { warn })),
    ];
    console.log(
      `[${name}] registered ${disposers.length} tools: ${[
        ...PROJECT_TOOL_NAMES,
        SERVE_TOOL,
        DETECT_TOOL,
        INIT_TOOL,
      ].join(', ')}`,
    );
    return () => {
      for (const dispose of disposers) dispose();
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
  // 插件其余能力（六个工具 / 引导 / 命令）照常可用，面板只是没有路由。
  //
  // 为什么不用行级 inject：inject 是硬依赖，服务缺失会让本插件整条 fiber
  // INACTIVE、`apply` 根本不执行（六个工具会一起消失）。
  // 为什么不用 apply 期软取：`ctx.get` 只返回提供方 fiber 已 ACTIVE 的服务，
  // webServer 稍晚就绪就永远拿不到路由——惰性注入等的就是那一刻。
  ctx.inject(['webServer'], (webCtx: Context) => {
    webCtx.effect(() => {
      const disposers = registerPanelRoutes(webCtx, warn, {
        manager,
        configDir,
      });
      return () => {
        for (const dispose of disposers) dispose();
      };
    });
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
