/**
 * `vitepress_build` 工具：一次性构建与受控清理。
 *
 * ## 为什么不受 `enabled` 限制
 *
 * 与 `vitepress_serve` 同口径：`enabled` 只管配置面监听是否激活，用户显式
 * 要求构建/清理是明确意图，不该被一个默认关闭的开关挡住。
 *
 * ## 工作区作用域
 *
 * `root` 必须是当前会话所属工作区里**已登记**的项目根。跨工作区返回
 * `notInWorkspace`——不能拿本会话权限去构建别人工作区的代码。
 *
 * ## 预检只告警
 *
 * 源码级预检（base 斜杠 / favicon / lang / hero / sidebar / 部署配置）只把
 * 发现追加到 `warnings`，永不阻断构建。结构化构建输出（warning / dead link /
 * error）按行解析，失败时附 stderr 尾部摘要与四条常见原因。
 *
 * @module dsh-vitepress/tools/build-tool
 */
import {
  defineTool,
  type ToolDefinition,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';
import { access, rm } from 'node:fs/promises';
import { join } from 'node:path';

import {
  BUILD_FAILURE_CAUSES,
  parseCleanTarget,
  resolveCleanPaths,
  resolveConfigPath,
  runPreflight,
  type CleanTarget,
} from '../build.ts';
import {
  DEFAULT_BUILD_TIMEOUT_MS,
  type BuildManager,
  type BuildRunResult,
} from '../build-process.ts';
import {
  findProjectIndex,
  isAbsoluteRoot,
  loadWorkspaceUnit,
  normalizeRoot,
  resolveConfigDir,
  type VitePressProject,
} from '../store.ts';
import {
  ProjectToolError,
  resolveCallerWorkspace,
  type WorkspaceFace,
} from './project-tools.ts';
import { json } from './json.ts';

/** 工具名。 */
export const BUILD_TOOL = 'vitepress_build';

/** 可注入依赖。 */
export interface BuildToolDeps {
  configDir?: () => string;
  warn?: (message: string) => void;
  manager?: BuildManager;
}

/** 把结果渲染成一行可读文本。 */
function renderResult(view: {
  action?: string;
  ok?: boolean;
  outDir?: string;
  durationMs?: number;
  exitCode?: number | null;
  timedOut?: boolean;
  warnings?: unknown[];
  deadLinks?: unknown[];
  errors?: unknown[];
  removed?: string[];
  absent?: string[];
  skipped?: string[];
}): Array<{ type: 'text'; text: string }> {
  if (view.action === 'clean') {
    const removed = view.removed ?? [];
    const absent = view.absent ?? [];
    const skipped = view.skipped ?? [];
    const errors = view.errors ?? [];
    // 失败绝不能渲染成「已清理」：人读文本是主要可见面，ok=false 必须显形。
    if (view.ok === false) {
      return [
        {
          type: 'text',
          text: `清理失败：${errors.join('；') || '（未给出原因）'}；已删 ${removed.length} 项。`,
        },
      ];
    }
    const parts: string[] = [];
    if (removed.length > 0) {
      parts.push(`已清理：${removed.join(', ')}`);
    }
    if (absent.length > 0) {
      parts.push(`本就不存在：${absent.join(', ')}`);
    }
    if (skipped.length > 0) {
      parts.push(`未触碰：${skipped.join(', ')}`);
    }
    if (parts.length === 0) {
      parts.push('无可清理项');
    }
    return [{ type: 'text', text: parts.join('；') }];
  }
  const status = view.ok === true ? '构建成功' : '构建失败';
  const detail =
    view.timedOut === true ? '（超时）' : `（退出码 ${view.exitCode ?? '?'}）`;
  return [
    {
      type: 'text',
      text:
        `${status}${detail}：${view.outDir ?? ''}；耗时 ${view.durationMs ?? 0}ms；` +
        `warning ${(view.warnings ?? []).length} / dead link ${(view.deadLinks ?? []).length} / error ${(view.errors ?? []).length}。`,
    },
  ];
}

/**
 * 构造 `vitepress_build` 工具定义。
 *
 * @param ctx cordis 上下文（软取 workspaceRegistry）。
 * @param deps 可注入依赖。
 */
export function createBuildTool(
  ctx: Context,
  deps: BuildToolDeps = {},
): ToolDefinition {
  const configDir = deps.configDir ?? (() => resolveConfigDir());
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const manager = deps.manager;
  const readWorkspaces = (): WorkspaceFace | undefined =>
    (ctx as { get?: (key: string) => unknown }).get?.('workspaceRegistry') as
      WorkspaceFace | undefined;

  const resolveProject = async (
    action: string,
    rootRaw: unknown,
    exec: ToolRunContext,
  ): Promise<{ root: string; project: VitePressProject }> => {
    if (typeof rootRaw !== 'string' || rootRaw.trim().length === 0) {
      throw new ProjectToolError(
        'invalidInput',
        `${action} 需要 root（已登记项目的绝对路径）。`,
      );
    }
    const root = normalizeRoot(rootRaw);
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
      throw new ProjectToolError(
        'notInWorkspace',
        `root ${JSON.stringify(root)} 不在当前工作区（${workspace.id}）已登记的项目里；请先用 vitepress_project_add 登记，或确认你调用的是正确的工作区。`,
      );
    }
    return { root, project: unit.projects[index] as VitePressProject };
  };

  return defineTool({
    name: BUILD_TOOL,
    description:
      'Build a registered VitePress project ONCE (vitepress build <docsRoot>, never --watch) ' +
      'or clean only its .vitepress/dist and .vitepress/cache. action=build returns ok, outDir, ' +
      'durationMs, warnings, deadLinks, errors and a stderr tail; preflight findings are ' +
      'warnings only and never block the build. Default timeout is 5 minutes and is ' +
      'configurable via timeoutMs. action=clean refuses any path outside docsRoot. Works ' +
      'regardless of the workspace `enabled` switch. root must be registered in the ' +
      'CURRENT workspace. vitepress must be installed in the project (devDependency): ' +
      'on Windows a global/PATH fallback is not supported and reports dependencyMissing.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['build', 'clean'],
        description:
          'build = one-shot static build; clean = remove dist/cache only.',
      },
      root: {
        type: 'string',
        required: true,
        description:
          'Absolute project root of an already-registered project in the current workspace.',
      },
      timeoutMs: {
        type: 'integer',
        description:
          'Optional build timeout in milliseconds (default 300000 = 5 minutes). On timeout the whole process tree is killed.',
      },
      target: {
        type: 'string',
        enum: ['all', 'dist', 'cache'],
        description:
          'Optional clean target. Only .vitepress/dist and .vitepress/cache under docsRoot may be removed; any path outside docsRoot is rejected.',
      },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => renderResult(value as Record<string, unknown>),
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const input = (args ?? {}) as {
        action?: unknown;
        root?: unknown;
        timeoutMs?: unknown;
        target?: unknown;
      };
      if (input.action !== 'build' && input.action !== 'clean') {
        throw new ProjectToolError(
          'invalidInput',
          'action 必须是 build / clean 之一。',
        );
      }
      const action = input.action;
      const { root, project } = await resolveProject(action, input.root, exec);

      if (action === 'clean') {
        const parsed = parseCleanTarget(input.target);
        if (!parsed.ok) {
          throw new ProjectToolError('invalidInput', parsed.message);
        }
        let resolved: ReturnType<typeof resolveCleanPaths>;
        try {
          resolved = resolveCleanPaths(root, project.docsRoot, parsed.target);
        } catch (error) {
          throw new ProjectToolError(
            'invalidInput',
            error instanceof Error ? error.message : String(error),
          );
        }
        const removed: string[] = [];
        const skipped: string[] = [];
        const absent: string[] = [];
        const errors: string[] = [];
        for (const path of resolved.paths) {
          const short = relativeToDocs(resolved.docsRootAbs, path);
          // 先探测存在性：`rm(force: true)` 对不存在的路径也会静默成功，
          // 若无条件计入 removed 就会虚报「删掉了其实没删过」的产物。
          try {
            await access(path);
          } catch {
            absent.push(short);
            continue;
          }
          try {
            await rm(path, { recursive: true, force: true });
            removed.push(short);
          } catch (error) {
            errors.push(
              `清理 ${path} 失败：${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        // 不在清理范围内、因而根本没有触碰的路径，明确告诉调用方。
        for (const short of skippedTargets(
          parsed.target,
          resolved.paths.map((p) => relativeToDocs(resolved.docsRootAbs, p)),
        )) {
          skipped.push(short);
        }
        return json({
          action,
          ok: errors.length === 0,
          root,
          removed,
          absent,
          skipped,
          errors,
        });
      }

      // action === 'build'
      let timeoutMs: number | undefined;
      if (input.timeoutMs !== undefined && input.timeoutMs !== null) {
        if (
          typeof input.timeoutMs !== 'number' ||
          !Number.isInteger(input.timeoutMs) ||
          input.timeoutMs < 1
        ) {
          throw new ProjectToolError(
            'invalidInput',
            'timeoutMs 必须是正整数（毫秒）。',
          );
        }
        timeoutMs = input.timeoutMs;
      }

      const outDir = join(root, project.docsRoot, '.vitepress', 'dist');
      const configPath = await resolveConfigPath(root, project.docsRoot);
      const findings = await runPreflight(root, project.docsRoot, configPath);
      const preflightWarnings = findings.map(
        (finding) => `[${finding.code}] ${finding.message}`,
      );
      for (const finding of findings) warn(`构建预检：${finding.message}`);

      if (manager === undefined) {
        throw new ProjectToolError(
          'buildUnavailable',
          '构建管理器未注入（BuildManager unavailable）。',
        );
      }
      const runResult: BuildRunResult = await manager.run({
        root,
        docsRoot: project.docsRoot,
        outDir,
        timeoutMs,
        signal: exec.signal,
      });
      const warnings = [...preflightWarnings, ...runResult.warnings];
      const causes = runResult.ok ? [] : [...BUILD_FAILURE_CAUSES];
      return json({ action, ...runResult, warnings, causes });
    },
  });
}

/**
 * 把绝对路径渲染成相对 docsRoot 的短路径。
 *
 * 分隔符要抹平：Windows 上 `resolve` 出来的是 `\`，直接拼 `/` 前缀匹配不上，
 * 会把整条绝对路径当成「短名」返回，removed / skipped 的语义就废了。
 */
function relativeToDocs(docsRootAbs: string, path: string): string {
  const base = docsRootAbs.replace(/[\\/]+$/, '').replace(/\\/g, '/');
  const normalized = path.replace(/\\/g, '/');
  return normalized.startsWith(`${base}/`)
    ? normalized.slice(base.length + 1)
    : normalized;
}

/**
 * 列出「因为不在本次清理范围内而完全没被触碰」的产物路径。
 *
 * `target=dist` 只动 dist，cache 就属于 skipped——调用方据此知道
 * 缓存还在，下次构建不会全量重建。
 */
function skippedTargets(
  target: CleanTarget,
  touched: readonly string[],
): string[] {
  const all = ['.vitepress/dist', '.vitepress/cache'];
  if (target === 'all') return [];
  return all.filter((name) => !touched.includes(name));
}

/** 供登记使用：缺省超时便于测试断言。 */
export { DEFAULT_BUILD_TIMEOUT_MS };
