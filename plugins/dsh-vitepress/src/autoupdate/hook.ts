/**
 * 会话结束自动更新钩子（扩 1）。
 *
 * 监听宿主的 `session/disposed` 事件（`packages/core/session/src/index.ts:60`
 * 声明的 `session/disposed(this: Scoped<Session>, session: Session)`），
 * 在会话结束时按**过滤三连**决定要不要动手：
 *
 * 1. 该工作区单元的 `autoUpdate.enabled` 开着；
 * 2. 该工作区**有**登记的文档站项目；
 * 3. 工作树**有实质变更**（`git status --porcelain` 非空）。
 *
 * 三条缺一即零动作，且**不跨工作区兜底**：配置按工作区隔离，
 * A 工作区的会话不该去更新 B 工作区的项目（裁定五）。
 *
 * 确认策略：首次自动触发先问一次用户（`ctx.userQuestions.ask` **不传 agent**，
 * 走全局 waterfall——传 agent 会撞 `CALLER_NOT_LIVE`，宿主
 * `packages/interaction/user-questions/lib/index.ts` 明确区分这两种问法），
 * 选择持久化到该工作区单元；拒绝则跳过本轮。
 *
 * 投递：见 `delivery.ts` 的 spike 结论——自动钩子拿不到活体父 agent，
 * 因此本钩子的正常归宿是**写入待办标记**（`autoUpdate.pending`），
 * 由面板与手动命令接手。
 */

import { loadWorkspaceUnit, updateWorkspaceUnit } from '../store.ts';
import type { WorkspaceFace } from '../tools/project-tools.ts';
import { collectSessionChanges, type GitRunner } from './changes.ts';
import {
  deliverWithRetry,
  type DeliveryOutcome,
  type DeliveryRequest,
} from './delivery.ts';
import { buildUpdatePrompt } from './prompt.ts';

/** 被 dispose 的会话的最小结构面。 */
export interface DisposedSessionFace {
  id: string;
  header: { cwd?: string };
}

/** 一次确认的结果（与 `src/commands/ask.ts` 的 AskOutcome 同形）。 */
export type AskResult =
  /** 用户作答了。 */
  | { kind: 'answered'; selected: string[] }
  /** 用户没有作答或明确取消——不算同意。 */
  | { kind: 'declined' }
  /** 服务不可用（无前台交互面）——不算同意。 */
  | { kind: 'unavailable'; reason: string };

/** 确认问答回调。 */
export type AskFn = (request: {
  id: string;
  question: string;
  options?: { label: string }[];
}) => Promise<AskResult>;

/** 钩子的依赖（全部可注入，便于单测）。 */
export interface AutoUpdateHookDeps {
  /** 配置目录（`<DSH_HOME>/plugins/dsh-vitepress`）。 */
  configDir: string;
  /**
   * 工作区注册表的**取值函数**（每次调用重新取）。
   *
   * 不能在 apply 期把注册表对象捕获下来：`workspaceRegistry` 是 async
   * provider，初始化完成前 `ctx.get` 返回 undefined，早捕获会永久留住
   * undefined 且永不自愈。
   */
  workspaces?: () => WorkspaceFace | undefined;
  /** git 执行器。 */
  git: GitRunner;
  /** 执行体（投递提示词）。 */
  deliver: (request: DeliveryRequest) => Promise<DeliveryOutcome>;
  /** 确认问答回调；缺省＝没法确认，钩子零动作。 */
  ask?: AskFn;
  /** 告警回调。 */
  warn?: (message: string) => void;
  /** 时钟（可注入，便于测试 60s 间隔）。 */
  now?: () => Date;
  /** 同一工作区两次自动触发的最小间隔（默认 60s）。 */
  minIntervalMs?: number;
}

/** 钩子的对外形状。 */
export interface AutoUpdateHook {
  /** 处理一次 `session/disposed`。 */
  handleSessionDisposed(session: DisposedSessionFace): Promise<void>;
  /** 已处理过的会话数（不含被过滤掉的重复事件）。 */
  handledCount(): number;
}

/** 自动触发的最小间隔（60s）。 */
export const AUTO_UPDATE_MIN_INTERVAL_MS = 60_000;

/** 确认题的 id（宿主侧不持久化，仅用于日志与单测断言）。 */
export const AUTO_UPDATE_CONFIRM_ID = 'dsh-vitepress-auto-update';

/** 确认题的题目。 */
export const AUTO_UPDATE_CONFIRM_QUESTION =
  '会话结束时要自动更新该工作区的 VitePress 文档吗？';

/** 允许自动更新的选项文案。 */
export const AUTO_UPDATE_ALLOW_OPTION = '允许自动更新';

/** 拒绝自动更新的选项文案。 */
export const AUTO_UPDATE_DENY_OPTION = '不要自动更新';

/**
 * 创建会话结束钩子。
 *
 * @param deps 依赖。
 */
export function createAutoUpdateHook(deps: AutoUpdateHookDeps): AutoUpdateHook {
  const now = deps.now ?? (() => new Date());
  const minIntervalMs = deps.minIntervalMs ?? AUTO_UPDATE_MIN_INTERVAL_MS;
  /** 单会话只自动触发一次。 */
  const seenSessions = new Set<string>();
  /** 每个工作区上一次自动触发的时刻。 */
  const lastAttempt = new Map<string, number>();
  /** 缺注册表的告警只打一次：session/disposed 每次会话结束都会来。 */
  let warnedMissingRegistry = false;
  /** 已就「没有问答面」告警过的工作区（每工作区只提示一次）。 */
  const warnedUnavailable = new Set<string>();

  async function handleSessionDisposed(
    session: DisposedSessionFace,
  ): Promise<void> {
    // 单会话不重入：同一个 session/disposed 事件可能被投递多次。
    if (seenSessions.has(session.id)) return;
    seenSessions.add(session.id);

    if (deps.workspaces === undefined) {
      if (!warnedMissingRegistry) {
        warnedMissingRegistry = true;
        deps.warn?.(
          '宿主未提供工作区注册表（workspaceRegistry），自动更新钩子不动作。',
        );
      }
      return;
    }
    const cwd = session.header.cwd;
    if (cwd === undefined) return;
    // 每次事件都重新取注册表：它是 async provider，早捕获会永久留住 undefined。
    const registry = deps.workspaces();
    if (registry === undefined) return;
    const workspace = await registry.resolveByPath(cwd);
    if (workspace === undefined) return;

    const unit = await loadWorkspaceUnit(deps.configDir, workspace.id);
    if (unit.autoUpdate.enabled !== true) return;
    if (unit.projects.length === 0) return;

    const timestamp = now().getTime();
    const previous = lastAttempt.get(workspace.id);
    if (previous !== undefined && timestamp - previous < minIntervalMs) return;

    // 先判有没有实质变更，**再**记节流时刻。
    // 反过来会把「摸不出来/没变更」的会话也算进 60s 窗口：子代理会话
    // （`SessionHeader.origin === 'subagent'`）结束时工作树往往还没有最终改动，
    // 一旦先记账，30 秒后主会话带着全部改动结束时就会被 `return` 静默吞掉。
    const changes = await collectSessionChanges(workspace.path, deps.git);
    if (!changes.hasChanges) return;
    lastAttempt.set(workspace.id, timestamp);

    // 首次自动触发要先确认；确认结果持久化在本工作区单元里。
    if (unit.autoUpdate.confirmed !== true) {
      if (deps.ask === undefined) {
        deps.warn?.('宿主没有提供问答服务，自动更新未获用户确认，本轮不执行。');
        return;
      }
      const answer = await deps.ask({
        id: AUTO_UPDATE_CONFIRM_ID,
        question: AUTO_UPDATE_CONFIRM_QUESTION,
        options: [
          { label: AUTO_UPDATE_ALLOW_OPTION },
          { label: AUTO_UPDATE_DENY_OPTION },
        ],
      });
      if (answer.kind === 'unavailable') {
        // 每个工作区只提示一次：headless 环境下每个会话结束都会走到这里。
        if (!warnedUnavailable.has(workspace.id)) {
          warnedUnavailable.add(workspace.id);
          deps.warn?.(
            `自动更新确认未获答复（${answer.reason}），本轮不执行，也不记为已确认。`,
          );
        }
        return;
      }
      const allowed =
        answer.kind === 'answered' &&
        answer.selected[0] === AUTO_UPDATE_ALLOW_OPTION;
      // 持久化失败不该让「用户已经点过同意」的这次更新整次作废：
      // 写不进去只告警，本轮照常投递；下次会话结束会再问一次。
      try {
        await updateWorkspaceUnit(
          deps.configDir,
          workspace.id,
          (document) => {
            document.autoUpdate = {
              ...(document.autoUpdate ?? {}),
              confirmed: allowed,
            };
          },
          now(),
          deps.warn,
        );
      } catch (error: unknown) {
        deps.warn?.(
          `自动更新确认结果写入失败（本轮照常执行，下次会话结束会再确认一次）：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      if (!allowed) return;
    }

    const prompt = buildUpdatePrompt({
      workspacePath: workspace.path,
      projects: unit.projects,
      files: changes.files,
      customContext: unit.customContext,
      reason: 'auto',
    });

    const outcome = await deliverWithRetry(
      deps.deliver,
      {
        cwd: workspace.path,
        prompt,
        files: changes.files,
      },
      deps.warn,
    );

    if (outcome.kind === 'pending') {
      await updateWorkspaceUnit(
        deps.configDir,
        workspace.id,
        (document) => {
          document.autoUpdate = {
            ...(document.autoUpdate ?? {}),
            pending: {
              at: now().toISOString(),
              files: changes.files,
            },
          };
        },
        now(),
        deps.warn,
      );
    }
  }

  return {
    handleSessionDisposed,
    handledCount: () => seenSessions.size,
  };
}
