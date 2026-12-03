/**
 * `vitepress_detect`：包装卡 1 的检测纯函数（卡 4 起工具数 4 → 5）。
 *
 * ## 为什么必须是工具而不是直接调纯函数
 *
 * 卡面口径：「agent 只能经工具调用引导链路才可达」。检测本身是纯函数，但
 * **首检状态落盘**（`probed`）是副作用——同一工作区不重复检测、不重复询问
 * 靠的就是这份状态。把纯函数直接暴露给 agent 会让「什么时候检测」变成
 * 不可追踪的自由行为，引导链路也就无从保证只提示一次。
 *
 * ## 首检状态（裁定五）
 *
 * - `probed`：最近一次检测结果快照（`at` / `hasVitepress` / `signals`）；
 * - `askedCreate`：是否已经问过「要不要建站」——置位后同一工作区不再询问。
 *
 * 两者都写在该工作区自己的配置单元里，**各工作区各问各的**，互不影响。
 * `askedCreate` 只在**明确询问过用户**之后由调用方置位（`markAsked: true`），
 * 检测本身不会自动置位——否则「没问过却再也不会问」就成了静默丢失引导。
 *
 * @module dsh-vitepress/tools/detect-tool
 */
import {
  defineTool,
  type ToolDefinition,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';

import {
  createNodeDetectFs,
  detectVitePressProject,
  type DetectFs,
  type DetectHints,
  type DetectResult,
} from '../detect.ts';
import {
  loadWorkspaceUnit,
  resolveConfigDir,
  updateWorkspaceUnit,
  type ProbedState,
} from '../store.ts';
import { json, type JsonLike } from './json.ts';
import {
  ProjectToolError,
  resolveCallerWorkspace,
  type WorkspaceFace,
} from './project-tools.ts';

/** 工具名（契约测试与文档引用同一份）。 */
export const DETECT_TOOL = 'vitepress_detect';

/** 松散 JSON 输出 schema。 */
const JSON_OUT = { type: 'json' } as const;

/** 检测工具依赖（测试可注入假实现）。 */
export interface DetectToolDeps {
  /** 解析插件配置目录（默认按 `$DSH_HOME` 推导）。 */
  configDir?: () => string;
  /** 告警出口（默认 console.warn）。 */
  warn?: (message: string) => void;
  /** 当前时刻（测试可注入）。 */
  now?: () => Date;
  /** 检测用文件系统读接口（默认走 node:fs）。 */
  fs?: DetectFs;
  /** 工作区注册表（缺省从 ctx 软取）。 */
  workspaces?: WorkspaceFace;
}

/**
 * 解析 `hints` 入参。
 *
 * 只做形状归一与去空白，不做路径合法性判断——`docsRoot` 的绝对性 / `..`
 * 逃逸在检测纯函数里由 `DetectHints` 消费方（探测路径拼接）自然处理，
 * 非法值不会造成越权读取（只是探测不到东西）。
 */
function parseHints(value: unknown): DetectHints | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ProjectToolError(
      'invalidInput',
      'hints 必须是对象，形如 { docsRoot?: string, packageDirs?: string[] }。',
    );
  }
  const record = value as Record<string, unknown>;
  const docsRootRaw = record.docsRoot;
  if (docsRootRaw !== undefined && typeof docsRootRaw !== 'string') {
    throw new ProjectToolError('invalidInput', 'hints.docsRoot 必须是字符串。');
  }
  const packageDirsRaw = record.packageDirs;
  if (packageDirsRaw !== undefined && !Array.isArray(packageDirsRaw)) {
    throw new ProjectToolError(
      'invalidInput',
      'hints.packageDirs 必须是字符串数组。',
    );
  }
  const docsRoot =
    typeof docsRootRaw === 'string' ? docsRootRaw.trim() : undefined;
  const packageDirs = Array.isArray(packageDirsRaw)
    ? packageDirsRaw
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : [];
  const hints: DetectHints = {
    ...(docsRoot === undefined || docsRoot.length === 0 ? {} : { docsRoot }),
    ...(packageDirs.length === 0 ? {} : { packageDirs }),
  };
  return Object.keys(hints).length === 0 ? undefined : hints;
}

/** 把检测结果压成落盘用的快照（信号只留摘要，避免配置单元无限膨胀）。 */
export function toProbedState(result: DetectResult, at: Date): ProbedState {
  return {
    at: at.toISOString(),
    hasVitepress: result.hasVitepress,
    signals: result.signals.map((signal) => signal.detail),
  };
}

/**
 * 创建 `vitepress_detect` 工具。
 *
 * @param ctx cordis 上下文（用于软取 workspaceRegistry）。
 * @param deps 可注入依赖（测试用）。
 * @returns 工具定义。
 */
export function createDetectTool(
  ctx: Context,
  deps: DetectToolDeps = {},
): ToolDefinition {
  const configDir = deps.configDir ?? ((): string => resolveConfigDir());
  const warn = deps.warn ?? ((message: string): void => console.warn(message));
  const now = deps.now ?? ((): Date => new Date());
  const detectFs = deps.fs ?? createNodeDetectFs();

  return defineTool({
    name: DETECT_TOOL,
    description:
      '检测指定项目根是否为 VitePress 文档站（读 package.json 依赖、docs:dev 类脚本与 .vitepress 结构三路信号），并记录该工作区的首检状态。agent 首次触达工作区项目时应先调用本工具再决定是否询问用户建站；同一工作区已检测过时返回 `alreadyProbed` 提示，避免重复打扰。',
    parameters: {
      root: {
        type: 'string',
        description:
          'Absolute path of the project root to inspect. Omit to use the calling session working directory.',
      },
      hints: {
        type: 'object',
        additionalProperties: false,
        description:
          'Extra project knowledge the pure detector cannot infer: { docsRoot?: string (relative to root), packageDirs?: string[] (monorepo sub-packages, max 10) }.',
        properties: {
          docsRoot: {
            type: 'string',
            description: 'Docs directory relative to root.',
          },
          packageDirs: {
            type: 'array',
            items: { type: 'string' },
            description: 'Monorepo sub-package directories.',
          },
        },
      },
      markAsked: {
        type: 'boolean',
        description:
          'Set the workspace askedCreate flag. Pass true ONLY after you actually asked the user whether to create a site.',
      },
      force: {
        type: 'boolean',
        description:
          'Re-detect even when a first-check state already exists (default false: returns the cached result).',
      },
    },
    output: {
      schema: JSON_OUT,
      render: (_args, value): Array<{ type: 'text'; text: string }> => {
        const record = value as Record<string, unknown>;
        const lines: string[] = [];
        if (record.alreadyProbed === true) {
          lines.push(
            `本工作区已检测过（${String(record.probedAt ?? '未知时间')}），未重复检测。`,
          );
          if (record.askedCreate === true) {
            lines.push('且已就建站询问过用户，不再重复询问。');
          }
        }
        const detected = record.detected as DetectResult | undefined;
        if (detected !== undefined) {
          lines.push(
            detected.hasVitepress
              ? `检测结果：是 VitePress 项目（置信度 ${detected.confidence}）。`
              : `检测结果：未发现 VitePress 站点（置信度 ${detected.confidence}）。`,
          );
          if (detected.docsRoot !== null) {
            lines.push(`文档目录：${detected.docsRoot}`);
          }
          for (const signal of detected.signals) {
            lines.push(`- ${signal.detail}`);
          }
        }
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    async execute(args, exec: ToolRunContext): Promise<JsonLike> {
      const workspaces =
        deps.workspaces ??
        ((ctx as { get?: (key: string) => unknown }).get?.(
          'workspaceRegistry',
        ) as WorkspaceFace | undefined);
      const workspace = await resolveCallerWorkspace(workspaces, exec);

      const rootRaw = (args as { root?: unknown }).root;
      if (rootRaw !== undefined && typeof rootRaw !== 'string') {
        throw new ProjectToolError('invalidInput', 'root 必须是字符串。');
      }
      const root =
        typeof rootRaw === 'string' && rootRaw.trim().length > 0
          ? rootRaw.trim()
          : workspace.path;

      const hints = parseHints((args as { hints?: unknown }).hints);
      const force = (args as { force?: unknown }).force === true;
      const markAsked = (args as { markAsked?: unknown }).markAsked === true;

      const configDirValue = configDir();
      const unit = await loadWorkspaceUnit(configDirValue, workspace.id, warn);

      // 首检状态命中且未强制：直接返回缓存，不重复检测、不重复打扰。
      if (!force && unit.probed !== null) {
        if (markAsked && !unit.askedCreate) {
          await updateWorkspaceUnit(
            configDirValue,
            workspace.id,
            (document) => {
              document.askedCreate = true;
            },
            now(),
            warn,
          );
        }
        return json({
          workspaceId: workspace.id,
          root,
          alreadyProbed: true,
          probedAt: unit.probed.at,
          hasVitepress: unit.probed.hasVitepress,
          signals: unit.probed.signals ?? [],
          askedCreate: markAsked || unit.askedCreate,
        });
      }

      const detected = await detectVitePressProject(root, detectFs, hints);
      const at = now();

      await updateWorkspaceUnit(
        configDirValue,
        workspace.id,
        (document) => {
          document.probed = toProbedState(detected, at);
          if (markAsked) document.askedCreate = true;
        },
        at,
        warn,
      );

      return json({
        workspaceId: workspace.id,
        root,
        alreadyProbed: false,
        detected,
        askedCreate: markAsked || unit.askedCreate,
      });
    },
  });
}
