/**
 * 面板数据通道（host 半区）：工作区列表 / 状态读 / 设置写 / 进程起停（卡 4）。
 *
 * ## 选型依据（卡面要求写进头注释）
 *
 * 卡面给了两条候选：**优先 `webServer.register` 路由**，备选
 * `remote.commands` 桥接。选路由，理由三条：
 *
 * 1. **零新概念**：`remote.commands` 需要客户端经 remote 层调一个 host 命令，
 *    每加一个开关就要多一个命令定义 + 一层序列化；而路由就是 HTTP，
 *    面板侧 `fetch` 直接用。
 * 2. **同源免鉴权**：面板与宿主 GUI 同源，路由天然继承宿主的访问控制
 *    （`webServer` 已在宿主层做了绑定地址与鉴权），不需要自己发明票据。
 * 3. **可读可调试**：`curl` 就能看到面板拿到的数据，排障成本最低。
 *
 * 代价：路由是「宿主进程级」的，拿不到会话上下文——所以**工作区 id 必须由
 * 客户端显式带上**（`?workspaceId=`）。这不是偷懒：宿主会话快照不含
 * `workspaceId`、工作区快照不含「当前工作区」字段，客户端侧同样无法反推，
 * 因此面板侧改为提供**工作区选择器**（选择结果持久化），跨工作区隔离则由
 * 本文件在 host 侧按 `workspaceId` 强制执行——面板只会看到所选工作区的
 * 登记项目与设置。
 *
 * ## 为什么不把 `webServer` 写进插件的 `inject`
 *
 * `inject` 是**硬依赖**：宿主形态缺该服务时插件 fiber 处于 INACTIVE，
 * `apply` 根本不执行——那七个工具（detect/init/serve/build/project×3）会跟着
 * 一起消失，headless 形态等于插件没装。所以本文件走**软取**
 * `ctx.get('webServer')`：取不到只告警并跳过面板路由，工具面毫发无损。
 * 同理 `workspaceRegistry` 也是软取（取不到时工作区列表返回空并标注
 * `available: false`）。
 *
 * ## 字段读写各归一家（卡面「字段读写各归一家」）
 *
 * 面板**只写** `enabled` / `defaultTheme` / `i18n.enabled` /
 * `autoUpdate.enabled` / `knowledge.*`；扩 3 **只读** `knowledge.*`。
 * `autoUpdate.confirmed` 与 `autoUpdate.pending` 只由扩 1 自己写
 * （确认问答与降级待办），面板只读——避免「点了开关就等于同意自动更新」。
 * 本文件不碰 `probed` / `askedCreate`（那是
 * `vitepress_detect` 的职责），也不碰 `projects`（那是 project 工具的职责）。
 *
 * @module dsh-vitepress/host/panel-routes
 */
import type { Context } from '@deepseek-ai/cordis';
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { ServeHandle, ServeManager } from '../process.ts';
import {
  loadWorkspaceUnit,
  resolveConfigDir,
  updateWorkspaceUnit,
  type KnowledgeConfig,
  type ProjectMode,
  type VitePressProject,
  type WorkspaceUnit,
} from '../store.ts';

/** 路由前缀（面板侧同一份常量）。 */
export const PANEL_ROUTE_PREFIX = '/dsh-vitepress';

/** 工作区列表路由路径。 */
export const PANEL_WORKSPACES_ROUTE = `${PANEL_ROUTE_PREFIX}/workspaces`;

/** 读路由路径（状态 + 进程）。 */
export const PANEL_STATE_ROUTE = `${PANEL_ROUTE_PREFIX}/state`;

/** 写路由路径（设置面）。 */
export const PANEL_SETTINGS_ROUTE = `${PANEL_ROUTE_PREFIX}/settings`;

/** 进程起停路由路径。 */
export const PANEL_SERVE_ROUTE = `${PANEL_ROUTE_PREFIX}/serve`;

/** 请求体上限（64KB）。 */
const MAX_BODY_BYTES = 64 * 1024;

/** 面板可见的设置面（严格白名单：只允许面板写这些字段）。 */
export interface PanelSettingsPatch {
  /** 该工作区的自动验证监听开关（与卡 3 watcher 共用同一字段）。 */
  enabled?: boolean;
  /** 默认主题名。 */
  defaultTheme?: string;
  /** i18n 开关（只影响新项目 init）。 */
  i18n?: { enabled?: boolean };
  /** 会话结束自动更新开关（扩 1；只管自动钩子，不管手动命令）。 */
  autoUpdate?: { enabled?: boolean };
  /** 知识桥接三件套。 */
  knowledge?: Partial<KnowledgeConfig>;
}

/** 面板可见的项目条目（登记信息 + 运行态）。 */
export interface PanelProject {
  /** 项目根绝对路径。 */
  root: string;
  /** 文档目录（相对 root）。 */
  docsRoot: string;
  /** 登记模式。 */
  mode: ProjectMode;
  /** 登记端口（缺省由上游自选）。 */
  port?: number;
  /** 当前是否有进程在跑。 */
  running: boolean;
  /** 实际监听端口（仅运行时有）。 */
  runningPort?: number;
  /** 可访问 URL（仅 dev 模式运行时有）。 */
  url?: string;
  /** 子进程 pid（仅运行时有）。 */
  pid?: number;
  /** 启动时刻（ISO，仅运行时有）。 */
  startedAt?: string;
}

/** 面板可见的知识桥接配置（在扩 3 的三件套上多带一个索引条目数）。 */
export type PanelKnowledge = KnowledgeConfig & {
  /**
   * 索引条目数。
   *
   * 扩 3 落地前恒为 `null`——面板据此显示「未建立索引」而不是谎报 0 条；
   * 扩 3 落地后由它填真实条目数。
   */
  indexedCount: number | null;
};

/** 面板读到的状态（返回体结构）。 */
export interface PanelState {
  /** 工作区 id（回显，便于客户端校验）。 */
  workspaceId: string;
  /** 该工作区是否已启用自动验证监听。 */
  enabled: boolean;
  /** 默认主题。 */
  defaultTheme: string;
  /** i18n 开关。 */
  i18n: { enabled: boolean };
  /**
   * 会话结束自动更新（扩 1）。
   *
   * `pending` 是降级产物：自动钩子在会话已死、拿不到活体父 agent 时
   * 把「该更新什么」记在这里等手动命令接手——面板必须展示它，否则
   * 用户永远不知道有过一次被降级的更新。
   */
  autoUpdate: {
    enabled: boolean;
    confirmed?: boolean;
    pending: { at: string; files: string[] } | null;
  };
  /** 知识桥接配置。 */
  knowledge: PanelKnowledge;
  /** 该工作区登记的项目（跨工作区项目不会出现）。 */
  projects: PanelProject[];
}

/** 工作区列表条目。 */
export interface PanelWorkspace {
  /** 工作区 id。 */
  id: string;
  /** 工作区目录。 */
  path: string;
  /** 工作区标题。 */
  title: string;
}

/** 工作区列表响应体。 */
export interface PanelWorkspacesResponse {
  /** 工作区条目（`available` 为 false 时恒为空）。 */
  workspaces: PanelWorkspace[];
  /** 工作区注册表是否可用（不可用时面板提示「工作区列表不可用」）。 */
  available: boolean;
}

/** 进程操作请求（严格白名单）。 */
export interface PanelServeCommand {
  /** 操作类型。 */
  action: 'start' | 'stop' | 'status';
  /** 项目根（绝对路径）。 */
  root: string;
  /** 启动模式（缺省用登记模式）。 */
  mode?: ProjectMode;
  /** 启动端口（缺省用登记端口）。 */
  port?: number;
}

/**
 * 最小 webServer 结构面（软取，不进 inject）。
 *
 * 路由对象直接用宿主 `@deepseek-ai/dsh-host-webserver` 的 `WebRoute` 类型
 * （仅类型依赖，运行时零 import）：这样 `kind` / `path` / `handler` 的形状
 * 由宿主契约钉死，宿主改签名时会在 typecheck 阶段报错，而不是等到
 * 线上才发现路由注册被拒。
 */
interface WebServerFace {
  register(route: WebRoute): () => void;
}

/** 最小工作区注册表结构面（软取）。 */
interface WorkspaceRegistryFace {
  list(): Array<{ id: string; path: string; title: string }>;
}

/** 面板路由的注入依赖（测试用）。 */
export interface PanelRouteDeps {
  /** 进程管理器（面板起停复用卡 3 的同一个实例）。 */
  manager?: ServeManager;
  /** 配置目录解析（测试用）。 */
  configDir?: () => string;
  /** 工作区注册表（软取不到时可显式注入）。 */
  workspaces?: WorkspaceRegistryFace;
  /** webServer（宿主就绪时由 `ctx.inject(['webServer'], …)` 回调注入；测试可直接给）。 */
  webServer?: WebServerFace;
  /**
   * 设置写入成功后的回调（扩 3：知识桥接开关变更时就地重启 watcher/索引）。
   * 不传则只在下次插件加载时生效。
   */
  onKnowledgeChanged?: (workspaceId: string) => void | Promise<void>;
}

/**
 * 把工作区单元 + 运行态压成面板状态。
 *
 * `projects` 只保留面板展示需要的字段——不把 `customContext.files` 这类
 * 可能很长的内容塞进面板响应（面板不展示它们）。
 *
 * @param workspaceId 工作区 id。
 * @param unit 该工作区生效单元。
 * @param handles 当前运行中的进程句柄。
 * @returns 面板状态。
 */
export function toPanelState(
  workspaceId: string,
  unit: WorkspaceUnit,
  handles: readonly ServeHandle[],
): PanelState {
  const byRoot = new Map(handles.map((handle) => [handle.root, handle]));
  return {
    workspaceId,
    enabled: unit.enabled,
    defaultTheme: unit.defaultTheme,
    i18n: { enabled: unit.i18n.enabled },
    autoUpdate: {
      enabled: unit.autoUpdate.enabled,
      ...(unit.autoUpdate.confirmed === undefined
        ? {}
        : { confirmed: unit.autoUpdate.confirmed }),
      pending: unit.autoUpdate.pending ?? null,
    },
    knowledge: { ...unit.knowledge, indexedCount: null },
    projects: unit.projects.map((project) => toPanelProject(project, byRoot)),
  };
}

/**
 * 单个项目条目 + 运行态。
 *
 * @param project 登记项目。
 * @param byRoot root → 句柄索引。
 * @returns 面板条目。
 */
function toPanelProject(
  project: VitePressProject,
  byRoot: ReadonlyMap<string, ServeHandle>,
): PanelProject {
  const handle = byRoot.get(project.root);
  return {
    root: project.root,
    docsRoot: project.docsRoot,
    mode: project.mode,
    ...(project.port === undefined ? {} : { port: project.port }),
    running: handle !== undefined,
    ...(handle === undefined
      ? {}
      : {
          runningPort: handle.port,
          ...(handle.url === undefined ? {} : { url: handle.url }),
          ...(handle.pid === undefined ? {} : { pid: handle.pid }),
          startedAt: handle.startedAt,
        }),
  };
}

/**
 * 校验并归一设置补丁。
 *
 * 严格白名单：未知键**直接报错**而不是静默丢弃——面板写错字段名时静默丢弃
 * 会让用户以为开关生效了，实际没落盘。这是配置面最容易踩的坑。
 *
 * @param raw 客户端提交的 JSON。
 * @returns 归一后的补丁。
 */
export function parseSettingsPatch(raw: unknown): PanelSettingsPatch {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('settings payload must be an object');
  }
  const record = raw as Record<string, unknown>;
  const allowed = new Set([
    'enabled',
    'defaultTheme',
    'i18n',
    'autoUpdate',
    'knowledge',
  ]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new Error(`unknown settings key: ${key}`);
    }
  }
  const patch: PanelSettingsPatch = {};
  if (record.enabled !== undefined) {
    if (typeof record.enabled !== 'boolean') {
      throw new Error('enabled must be a boolean');
    }
    patch.enabled = record.enabled;
  }
  if (record.defaultTheme !== undefined) {
    if (
      typeof record.defaultTheme !== 'string' ||
      record.defaultTheme.trim().length === 0
    ) {
      throw new Error('defaultTheme must be a non-empty string');
    }
    patch.defaultTheme = record.defaultTheme.trim();
  }
  if (record.i18n !== undefined) {
    const i18n = record.i18n;
    if (typeof i18n !== 'object' || i18n === null || Array.isArray(i18n)) {
      throw new Error('i18n must be an object');
    }
    const i18nRecord = i18n as Record<string, unknown>;
    if (i18nRecord.enabled !== undefined) {
      if (typeof i18nRecord.enabled !== 'boolean') {
        throw new Error('i18n.enabled must be a boolean');
      }
      patch.i18n = { enabled: i18nRecord.enabled };
    }
  }
  if (record.autoUpdate !== undefined) {
    const autoUpdate = record.autoUpdate;
    if (
      typeof autoUpdate !== 'object' ||
      autoUpdate === null ||
      Array.isArray(autoUpdate)
    ) {
      throw new Error('autoUpdate must be an object');
    }
    const autoRecord = autoUpdate as Record<string, unknown>;
    for (const key of Object.keys(autoRecord)) {
      // `confirmed` / `pending` 归插件自己管：面板改开关不代表用户重新确认，
      // 也不该能伪造「已确认」或抹掉待办。
      if (key !== 'enabled') {
        throw new Error(`unknown autoUpdate key: ${key}`);
      }
    }
    if (autoRecord.enabled !== undefined) {
      if (typeof autoRecord.enabled !== 'boolean') {
        throw new Error('autoUpdate.enabled must be a boolean');
      }
      patch.autoUpdate = { enabled: autoRecord.enabled };
    }
  }
  if (record.knowledge !== undefined) {
    const knowledge = record.knowledge;
    if (
      typeof knowledge !== 'object' ||
      knowledge === null ||
      Array.isArray(knowledge)
    ) {
      throw new Error('knowledge must be an object');
    }
    const knowledgeRecord = knowledge as Record<string, unknown>;
    const knowledgePatch: Partial<KnowledgeConfig> = {};
    if (knowledgeRecord.enabled !== undefined) {
      if (typeof knowledgeRecord.enabled !== 'boolean') {
        throw new Error('knowledge.enabled must be a boolean');
      }
      knowledgePatch.enabled = knowledgeRecord.enabled;
    }
    if (knowledgeRecord.exportEnabled !== undefined) {
      if (typeof knowledgeRecord.exportEnabled !== 'boolean') {
        throw new Error('knowledge.exportEnabled must be a boolean');
      }
      knowledgePatch.exportEnabled = knowledgeRecord.exportEnabled;
    }
    if (knowledgeRecord.tokenBudget !== undefined) {
      const budget = knowledgeRecord.tokenBudget;
      if (
        typeof budget !== 'number' ||
        !Number.isFinite(budget) ||
        budget <= 0
      ) {
        throw new Error('knowledge.tokenBudget must be a positive number');
      }
      knowledgePatch.tokenBudget = Math.round(budget);
    }
    if (Object.keys(knowledgePatch).length > 0) {
      patch.knowledge = knowledgePatch;
    }
  }
  return patch;
}

/**
 * 校验进程操作请求。
 *
 * 严格白名单 + 严格类型：面板传错动作名/模式名一律报错，不做「猜一个默认值」
 * 的宽容处理——否则面板上的模式选择器失灵时会静默按另一种模式起进程。
 *
 * @param raw 客户端提交的 JSON。
 * @returns 归一后的命令。
 */
export function parseServeCommand(raw: unknown): PanelServeCommand {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('serve payload must be an object');
  }
  const record = raw as Record<string, unknown>;
  const allowed = new Set(['action', 'root', 'mode', 'port']);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new Error(`unknown serve key: ${key}`);
    }
  }
  if (
    record.action !== 'start' &&
    record.action !== 'stop' &&
    record.action !== 'status'
  ) {
    throw new Error('action must be start, stop or status');
  }
  if (typeof record.root !== 'string' || record.root.trim().length === 0) {
    throw new Error('root must be a non-empty string');
  }
  const command: PanelServeCommand = {
    action: record.action,
    root: record.root.trim(),
  };
  if (record.mode !== undefined) {
    if (record.mode !== 'dev' && record.mode !== 'preview') {
      throw new Error('mode must be dev or preview');
    }
    command.mode = record.mode;
  }
  if (record.port !== undefined) {
    const port = record.port;
    if (
      typeof port !== 'number' ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      throw new Error('port must be an integer between 1 and 65535');
    }
    command.port = port;
  }
  return command;
}

/** 写 JSON 响应。 */
function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

/** 读请求体（JSON），超限抛错。 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new Error('request body too large');
    }
    chunks.push(buffer);
  }
  if (size === 0) return null;
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

/** 从请求 URL 里取查询参数。 */
function queryOf(req: IncomingMessage): URLSearchParams {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  return url.searchParams;
}

/** 错误文案归一。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 注册面板路由。
 *
 * `webServer` 与 `workspaceRegistry` 都走软取：headless 形态没有它们，
 * 硬注入会让插件停摆。取不到时告警并跳过——工具面与引导链路完全不受影响，
 * 只是面板拿不到数据。
 *
 * @param ctx cordis 上下文。
 * @param warn 告警出口。
 * @param deps 注入依赖（测试用）。
 * @returns 清理函数数组（服务不可用时为空）。
 */
export function registerPanelRoutes(
  ctx: Context,
  warn: (message: string) => void,
  deps: PanelRouteDeps = {},
): Array<() => void> {
  const getter = (ctx as { get?: (key: string) => unknown }).get;
  // webServer 三选一：显式注入 → 上下文上的服务（`ctx.inject` 的子上下文把
  // 声明过的服务混进 ctx）→ 软取。三条都拿不到才降级。
  // 注意：cordis 的上下文是代理，读未声明的属性会抛
  // "cannot get property ... without inject"，所以属性读取必须兜底。
  const readContextWebServer = (): WebServerFace | undefined => {
    try {
      return (ctx as unknown as { webServer?: WebServerFace }).webServer;
    } catch {
      return undefined;
    }
  };
  const webServer =
    deps.webServer ??
    readContextWebServer() ??
    (getter?.call(ctx, 'webServer') as WebServerFace | undefined);
  if (webServer === undefined || typeof webServer.register !== 'function') {
    warn('webServer 服务不可用，跳过面板数据路由注册（工具面不受影响）');
    return [];
  }
  // 工作区注册表**每次请求时软取**：它的提供方初始化是 async，apply 期取值
  // 可能拿到 undefined 并被闭包永久留住——注册表随后就绪也不自愈。
  const resolveWorkspaces = (): WorkspaceRegistryFace | undefined =>
    deps.workspaces ??
    (getter?.call(ctx, 'workspaceRegistry') as
      WorkspaceRegistryFace | undefined);
  const configDir = deps.configDir ?? ((): string => resolveConfigDir());
  const manager = deps.manager;
  const disposers: Array<() => void> = [];

  /** 读某工作区单元 + 运行态。 */
  const readState = async (workspaceId: string): Promise<PanelState> => {
    const unit = await loadWorkspaceUnit(configDir(), workspaceId, warn);
    const handles = manager?.status() ?? [];
    return toPanelState(workspaceId, unit, handles);
  };

  try {
    disposers.push(
      webServer.register({
        kind: 'exact',
        path: PANEL_WORKSPACES_ROUTE,
        handler: async (req, res): Promise<void> => {
          if (req.method !== 'GET') {
            sendJson(res, 405, { error: 'method not allowed' });
            return;
          }
          const registry = resolveWorkspaces();
          const available = registry !== undefined;
          const list = available ? registry.list() : [];
          sendJson(res, 200, {
            workspaces: list.map((item) => ({
              id: String(item.id),
              path: item.path,
              title: item.title,
            })),
            available,
          } satisfies PanelWorkspacesResponse);
        },
      }),
    );

    disposers.push(
      webServer.register({
        kind: 'exact',
        path: PANEL_STATE_ROUTE,
        handler: async (req, res): Promise<void> => {
          const workspaceId = queryOf(req).get('workspaceId');
          if (workspaceId === null || workspaceId.trim().length === 0) {
            sendJson(res, 400, {
              error: 'missing workspaceId query parameter',
            });
            return;
          }
          try {
            sendJson(res, 200, await readState(workspaceId.trim()));
          } catch (error) {
            sendJson(res, 500, {
              error: `failed to read workspace unit: ${messageOf(error)}`,
            });
          }
        },
      }),
    );

    disposers.push(
      webServer.register({
        kind: 'exact',
        path: PANEL_SETTINGS_ROUTE,
        handler: async (req, res): Promise<void> => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { error: 'method not allowed' });
            return;
          }
          const workspaceId = queryOf(req).get('workspaceId');
          if (workspaceId === null || workspaceId.trim().length === 0) {
            sendJson(res, 400, {
              error: 'missing workspaceId query parameter',
            });
            return;
          }
          let patch: PanelSettingsPatch;
          try {
            patch = parseSettingsPatch(await readJsonBody(req));
          } catch (error) {
            sendJson(res, 400, {
              error: `invalid settings payload: ${messageOf(error)}`,
            });
            return;
          }
          try {
            await updateWorkspaceUnit(
              configDir(),
              workspaceId.trim(),
              (document) => {
                if (patch.enabled !== undefined) {
                  document.enabled = patch.enabled;
                }
                if (patch.defaultTheme !== undefined) {
                  document.defaultTheme = patch.defaultTheme;
                }
                if (patch.i18n?.enabled !== undefined) {
                  document.i18n = { enabled: patch.i18n.enabled };
                }
                if (patch.autoUpdate?.enabled !== undefined) {
                  // 只改开关；`confirmed` / `pending` 原样保留。
                  document.autoUpdate = {
                    ...(document.autoUpdate ?? {}),
                    enabled: patch.autoUpdate.enabled,
                  };
                }
                if (patch.knowledge !== undefined) {
                  document.knowledge = {
                    ...document.knowledge,
                    ...patch.knowledge,
                  };
                }
              },
              new Date(),
              warn,
            );
            if (patch.knowledge !== undefined) {
              // 开关变更后让知识桥接按新配置重建 watcher 与索引；失败不回滚
              // 已落盘的设置，只告警（下次加载仍会按新配置生效）。
              try {
                await deps.onKnowledgeChanged?.(workspaceId.trim());
              } catch (error) {
                warn(
                  `知识桥接重启失败（设置已保存）：${error instanceof Error ? error.message : String(error)}`,
                );
              }
            }
            sendJson(res, 200, await readState(workspaceId.trim()));
          } catch (error) {
            sendJson(res, 500, {
              error: `failed to write workspace unit: ${messageOf(error)}`,
            });
          }
        },
      }),
    );

    disposers.push(
      webServer.register({
        kind: 'exact',
        path: PANEL_SERVE_ROUTE,
        handler: async (req, res): Promise<void> => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { error: 'method not allowed' });
            return;
          }
          const workspaceId = queryOf(req).get('workspaceId');
          if (workspaceId === null || workspaceId.trim().length === 0) {
            sendJson(res, 400, {
              error: 'missing workspaceId query parameter',
            });
            return;
          }
          let command: PanelServeCommand;
          try {
            command = parseServeCommand(await readJsonBody(req));
          } catch (error) {
            sendJson(res, 400, {
              error: `invalid serve payload: ${messageOf(error)}`,
            });
            return;
          }
          if (manager === undefined) {
            sendJson(res, 503, { error: 'serve manager unavailable' });
            return;
          }
          try {
            const unit = await loadWorkspaceUnit(
              configDir(),
              workspaceId.trim(),
              warn,
            );
            const project = unit.projects.find(
              (item) => item.root === command.root,
            );
            if (project === undefined) {
              sendJson(res, 404, {
                error: 'project is not registered in this workspace',
              });
              return;
            }
            if (command.action === 'status') {
              const handle = manager.status(command.root)[0];
              sendJson(res, 200, {
                action: 'status',
                root: project.root,
                running: handle !== undefined,
                ...(handle === undefined
                  ? {}
                  : {
                      port: handle.port,
                      url: handle.url,
                      pid: handle.pid,
                      startedAt: handle.startedAt,
                    }),
              });
              return;
            }
            if (command.action === 'stop') {
              const stopped = await manager.stop(command.root);
              sendJson(res, 200, {
                action: 'stop',
                root: project.root,
                stopped,
              });
              return;
            }
            const preferredPort = command.port ?? project.port;
            const handle = await manager.start({
              root: project.root,
              docsRoot: project.docsRoot,
              mode: command.mode ?? project.mode,
              ...(preferredPort === undefined ? {} : { port: preferredPort }),
            });
            sendJson(res, 200, {
              action: 'start',
              root: handle.root,
              mode: handle.mode,
              port: handle.port,
              url: handle.url,
              pid: handle.pid,
              startedAt: handle.startedAt,
            });
          } catch (error) {
            sendJson(res, 500, {
              error: `failed to handle serve command: ${messageOf(error)}`,
            });
          }
        },
      }),
    );
  } catch (error) {
    for (const dispose of disposers) dispose();
    warn(`面板路由注册失败：${messageOf(error)}`);
    return [];
  }

  return disposers;
}
