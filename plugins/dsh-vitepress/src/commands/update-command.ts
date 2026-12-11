/**
 * 手动文档更新命令（扩 1）。
 *
 * 命令名 `vitepress-update-docs`。它与自动钩子**共用同一条更新管线**
 * （采集变更清单 → 取 customContext → 组装提示词 → 交给执行体投递），
 * 差别只有两处：
 *
 * - **不受 `autoUpdate.enabled` 限制**——手动触发是用户的显式意愿，
 *   `enabled` 只管自动钩子；
 * - **拿得到活体父 agent**（`invocation.agent`），因此可以直接起隔离子代理，
 *   不必降级成待办标记（见 `delivery.ts` 的 spike 结论）。
 *
 * 该工作区没有登记任何文档站项目时，命令不做事，只提示走
 * `vitepress_project_add` / `vitepress_init`。
 */

import type { Context } from '@deepseek-ai/cordis';
import {
  collectSessionChanges,
  type GitRunner,
  type SessionChangeSet,
} from '../autoupdate/changes.ts';
import {
  deliverWithRetry,
  type DeliveryOutcome,
  type DeliveryRequest,
} from '../autoupdate/delivery.ts';
import { buildUpdatePrompt } from '../autoupdate/prompt.ts';
import { resolveConfigDir, updateWorkspaceUnit } from '../store.ts';
import {
  CommandError,
  resolveCommandScope,
  type CommandInvocationFace,
  type CommandOutcome,
  type CommandScopeDeps,
} from './scope.ts';

/** 命令名。 */
export const UPDATE_DOCS_COMMAND = 'vitepress-update-docs';

/** 命令说明（宿主命令列表里展示）。 */
export const UPDATE_DOCS_COMMAND_DESCRIPTION =
  '手动触发该工作区的 VitePress 文档更新：采集变更清单与 customContext，交给隔离子代理只更新受影响段落。';

/** 命令依赖。 */
export interface UpdateCommandDeps extends CommandScopeDeps {
  /** git 执行器。 */
  git: GitRunner;
  /** 执行体（投递提示词）。 */
  deliver: (request: DeliveryRequest) => Promise<DeliveryOutcome>;
}

/**
 * 执行手动更新命令。
 *
 * @param ctx cordis 上下文。
 * @param invocation 命令调用上下文。
 * @param deps 依赖。
 */
export async function runUpdateDocsCommand(
  ctx: Context,
  invocation: CommandInvocationFace,
  deps: UpdateCommandDeps,
): Promise<CommandOutcome> {
  let scope;
  const configDir = deps.configDir ?? resolveConfigDir;
  try {
    scope = await resolveCommandScope(ctx, invocation, deps);
  } catch (error: unknown) {
    if (error instanceof CommandError) {
      return { kind: 'error', text: error.message };
    }
    throw error;
  }

  if (scope.projects.length === 0) {
    return {
      kind: 'error',
      text: '该工作区还没有登记任何 VitePress 文档站项目，暂时没有可更新的文档。请先运行 vitepress_project_add 登记已有站点，或用 vitepress_init 新建一个。',
    };
  }

  const changes = await collectSessionChanges(scope.workspace.path, deps.git);
  const prompt = buildUpdatePrompt({
    workspacePath: scope.workspace.path,
    projects: scope.projects,
    files: changes.files,
    customContext: scope.unit.customContext,
    reason: 'manual',
  });

  // 与自动钩子共用同一条「重试一次」策略：投递失败不会再静默降级。
  const outcome = await deliverWithRetry(
    deps.deliver,
    {
      cwd: scope.workspace.path,
      prompt,
      files: changes.files,
      // 命令拿得到活体 agent，这正是手动路径能直接起子代理的原因。
      parent: invocation.agent,
      // 命令可以被打断：把取消信号一路透传给子代理启动。
      ...(invocation.signal === undefined ? {} : { signal: invocation.signal }),
    },
    deps.warn,
  );

  if (outcome.kind === 'subagent') {
    // 待办已经在真跑，清标记只是收尾：清不掉不该把「已派出」变成报错。
    try {
      await updateWorkspaceUnit(
        configDir(),
        scope.workspace.id,
        (document) => {
          document.autoUpdate = {
            ...(document.autoUpdate ?? {}),
            pending: null,
          };
        },
        new Date(),
        deps.warn,
      );
    } catch (error: unknown) {
      deps.warn?.(
        `待办标记清理失败（子代理已在运行，不影响本次更新）：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return {
      kind: 'success',
      text: `已派出隔离子代理更新文档（子代理 ${outcome.id}）。${describeFiles(changes)}子代理只改受影响段落，不会全量重写。`,
    };
  }

  // 降级为待办：写不进去也要如实告诉用户，别把「没记下」说成「记下了」。
  try {
    await updateWorkspaceUnit(
      configDir(),
      scope.workspace.id,
      (document) => {
        document.autoUpdate = {
          ...(document.autoUpdate ?? {}),
          pending: {
            at: new Date().toISOString(),
            files: changes.files,
          },
        };
      },
      new Date(),
      deps.warn,
    );
  } catch (error: unknown) {
    return {
      kind: 'error',
      text: `暂时没有可挂子代理的活体 agent（${outcome.reason}），且待办标记也写入失败（${
        error instanceof Error ? error.message : String(error)
      }）。请稍后再执行一次 /${UPDATE_DOCS_COMMAND}。`,
    };
  }
  return {
    kind: 'success',
    text: `暂时没有可挂子代理的活体 agent（${outcome.reason}），已把本次更新记为待办：面板的「自动更新」区会显示待办条目，你也可以稍后再执行一次 /${UPDATE_DOCS_COMMAND}。`,
  };
}

/**
 * 描述本轮变更清单（含 git 探测失败时的如实说明）。
 *
 * @param changes 变更集合。
 */
function describeFiles(changes: SessionChangeSet): string {
  if (changes.error !== undefined) {
    return `git 变更探测失败（${changes.error}），子代理会自行读取工作树判断受影响段落。`;
  }
  if (!changes.hasChanges) {
    return '本轮工作树没有未提交改动，子代理会自行判断是否有受影响段落。';
  }
  return `本轮变更文件 ${changes.files.length} 个。`;
}
