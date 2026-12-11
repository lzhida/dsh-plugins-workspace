/**
 * `vitepress_serve` 工具：手动按需启停 vitepress 进程。
 *
 * ## 为什么不受 `enabled` 限制
 *
 * `enabled` 管的是**监听是否激活**（自动提示），不是「能不能用这个工具」。
 * 用户显式调用 `vitepress_serve` 永远可用——手动要求在线验证是明确的意图，
 * 不该被一个默认关闭的开关挡住。
 *
 * ## 工作区作用域
 *
 * `start` 必须校验 `root` 属于当前会话所属工作区：跨工作区启动等于拿本会话
 * 的权限去跑别人工作区的代码，返回 `notInWorkspace` 而不是静默执行。
 *
 * @module dsh-vitepress/tools/serve-tool
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';

import {
  findProjectIndex,
  isAbsoluteRoot,
  loadWorkspaceUnit,
  normalizeRoot,
  resolveConfigDir,
  type ProjectMode,
  type VitePressProject,
} from '../store.ts';
import type { ServeHandle, ServeManager } from '../process.ts';
import {
  ProjectToolError,
  resolveCallerWorkspace,
  type WorkspaceFace,
} from './project-tools.ts';
import { json } from './json.ts';

/** 工具名。 */
export const SERVE_TOOL = 'vitepress_serve';

/** serve 工具可注入依赖。 */
export interface ServeToolDeps {
  /** 配置目录（缺省自解析）。 */
  configDir?: () => string;
  /** 告警出口。 */
  warn?: (message: string) => void;
  /** 进程管理器（缺省由 index.ts 传入共享实例）。 */
  manager?: ServeManager;
}

/** 把任意可序列化值收窄为 JsonLike（共享实现，见 ./json.ts）。 */

/** 渲染句柄为一行文本。 */
function renderHandle(handle: ServeHandle): string {
  return `- ${handle.root}（docsRoot=${handle.docsRoot}, mode=${handle.mode}）→ ${handle.url}（pid=${handle.pid ?? '?'}, 启动于 ${handle.startedAt}）`;
}

/** 渲染空状态。 */
function renderIdle(): string {
  return '（当前没有运行中的 vitepress 进程）';
}

/**
 * 构造 `vitepress_serve` 工具定义。
 *
 * @param ctx cordis 上下文（软取 workspaceRegistry）。
 * @param manager 进程管理器。
 * @param deps 可注入依赖。
 * @returns 工具定义。
 */
export function createServeTool(
  ctx: Context,
  manager: ServeManager,
  deps: ServeToolDeps = {},
): ToolDefinition {
  const configDir = deps.configDir ?? (() => resolveConfigDir());
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const readWorkspaces = (): WorkspaceFace | undefined =>
    (ctx as { get?: (key: string) => unknown }).get?.('workspaceRegistry') as
      WorkspaceFace | undefined;

  return defineTool({
    name: SERVE_TOOL,
    description:
      'Start, stop, or inspect the vitepress process of ONE registered project in the ' +
      'CURRENT workspace. action=start launches `vitepress dev <docsRoot>` (HMR) for ' +
      'mode=dev projects or `vitepress build --watch` (static rebuild) for mode=preview, ' +
      'auto-probing a free port from 5173 (dev) / 4173 (preview). action=stop kills the ' +
      'whole process tree. action=status lists running processes. The tool works ' +
      'regardless of the workspace `enabled` switch (that switch only gates the config ' +
      'watcher); root must already be registered in the current workspace.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['start', 'stop', 'status'],
        description:
          'start = launch a process; stop = kill it (whole tree); status = list running ones.',
      },
      root: {
        type: 'string',
        description:
          'Absolute project root of an already-registered project. Required for start/stop; omit for status to list all.',
      },
      mode: {
        type: 'string',
        enum: ['dev', 'preview'],
        description:
          'Optional override for start: dev = `vitepress dev` (HMR), preview = `vitepress build --watch`. Defaults to the registered project mode.',
      },
      port: {
        type: 'integer',
        description:
          'Optional preferred port for start (1..65535). Falls back to the next free port when taken.',
      },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => {
        const view = value as {
          action?: string;
          started?: boolean;
          stopped?: boolean;
          url?: string;
          reason?: string;
          processes?: ServeHandle[];
        };
        if (view.action === 'status') {
          const list = view.processes ?? [];
          return [
            {
              type: 'text',
              text:
                list.length === 0
                  ? renderIdle()
                  : `运行中 ${list.length} 个进程：\n${list.map(renderHandle).join('\n')}`,
            },
          ];
        }
        if (view.action === 'stop') {
          return [
            {
              type: 'text',
              text:
                view.stopped === true
                  ? `已停止 ${view.url ?? ''} 的 vitepress 进程（整树已 kill）。`
                  : `没有该项目的运行中进程（${view.reason ?? 'notRunning'}）。`,
            },
          ];
        }
        return [
          {
            type: 'text',
            text:
              view.started === true
                ? `vitepress 已启动：${view.url ?? ''}`
                : `未能启动（${view.reason ?? 'unknown'}）。`,
          },
        ];
      },
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const input = (args ?? {}) as {
        action?: unknown;
        root?: unknown;
        mode?: unknown;
        port?: unknown;
      };
      const action = input.action;
      if (action !== 'start' && action !== 'stop' && action !== 'status') {
        throw new ProjectToolError(
          'invalidInput',
          'action 必须是 start / stop / status 之一。',
        );
      }

      if (action === 'status') {
        const rootRaw = input.root;
        // status 也要守工作区边界：缺省「列全部」会把别的工作区的运行中
        // 进程（含绝对路径）泄露给当前会话，带 root 时也不能对未登记 /
        // 跨工作区的 root 静默返回空数组。
        const workspace = await resolveCallerWorkspace(readWorkspaces(), exec);
        const unit = await loadWorkspaceUnit(configDir(), workspace.id, warn);
        const allowed = new Set(
          unit.projects.map((project) => normalizeRoot(project.root)),
        );

        if (rootRaw === undefined) {
          const processes = manager
            .status()
            .filter((handle) => allowed.has(normalizeRoot(handle.root)));
          return json({ action, processes });
        }
        if (typeof rootRaw !== 'string' || rootRaw.trim().length === 0) {
          throw new ProjectToolError('invalidInput', 'root 必须是非空字符串。');
        }
        const root = normalizeRoot(rootRaw);
        if (!allowed.has(root)) {
          throw new ProjectToolError(
            'notInWorkspace',
            `root ${JSON.stringify(root)} 不在当前工作区（${workspace.id}）已登记的项目里；请先用 vitepress_project_add 登记，或确认你调用的是正确的工作区。`,
          );
        }
        const processes = manager.status(root);
        return json({ action, processes });
      }

      if (typeof input.root !== 'string' || input.root.trim().length === 0) {
        throw new ProjectToolError(
          'invalidInput',
          `${action} 需要 root（已登记项目的绝对路径）。`,
        );
      }
      const root = normalizeRoot(input.root);
      if (!isAbsoluteRoot(root)) {
        throw new ProjectToolError(
          'invalidInput',
          `root 必须是绝对路径（收到 ${JSON.stringify(root)}）。`,
        );
      }

      const workspace = await resolveCallerWorkspace(readWorkspaces(), exec);
      const unit = await loadWorkspaceUnit(configDir(), workspace.id, warn);
      const index = findProjectIndex(unit.projects, root);
      if (index < 0) {
        // 跨工作区 / 未登记都不执行：拿本会话权限跑别人工作区的代码是越权。
        throw new ProjectToolError(
          'notInWorkspace',
          `root ${JSON.stringify(root)} 不在当前工作区（${workspace.id}）已登记的项目里；请先用 vitepress_project_add 登记，或确认你调用的是正确的工作区。`,
        );
      }
      const project = unit.projects[index] as VitePressProject;

      if (action === 'stop') {
        // 先取实际运行句柄——stop 之后运行表就空了，端口信息随之消失。
        const running = manager.status(root)[0];
        const stopped = await manager.stop(root);
        return json({
          action,
          stopped,
          root,
          ...(stopped && running !== undefined
            ? { url: running.url, port: running.port }
            : stopped
              ? {}
              : { reason: 'notRunning' }),
        });
      }

      // action === 'start'
      const modeRaw = input.mode;
      let mode: ProjectMode;
      if (modeRaw === undefined || modeRaw === null) {
        mode = project.mode;
      } else if (modeRaw === 'dev' || modeRaw === 'preview') {
        mode = modeRaw;
      } else {
        throw new ProjectToolError(
          'invalidInput',
          'mode 只接受 dev 或 preview。',
        );
      }

      let port: number | undefined;
      if (input.port !== undefined && input.port !== null) {
        if (
          typeof input.port !== 'number' ||
          !Number.isInteger(input.port) ||
          input.port < 1 ||
          input.port > 65535
        ) {
          throw new ProjectToolError(
            'invalidInput',
            'port 必须是 1..65535 的整数。',
          );
        }
        port = input.port;
      }

      const handle = await manager.start({
        root,
        docsRoot: project.docsRoot,
        mode,
        ...(port === undefined ? {} : { port }),
      });
      return json({ action, started: true, ...handle });
    },
  });
}
