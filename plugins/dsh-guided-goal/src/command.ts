/**
 * `/guided-goal` 命令编排：存在性检查 → 访谈或解析 5 段契约 → goals.create → 摘要。
 *
 * goal 的创建只发生在宿主侧命令 handler 里（人类按的命令），不经过模型：
 * `ctx.goals.create(invocation.agent, …)` 登记的人类授权就是这次命令调用本身。
 */

import type {
  CommandInvocation,
  CommandResult,
} from '@deepseek-ai/dsh-commands';
import type {
  CreateGoalRequest,
  GoalService,
  GoalView,
} from '@deepseek-ai/dsh-goal';
import type { UserQuestionService } from '@deepseek-ai/dsh-user-questions';
import {
  CONTRACT_FIELDS,
  DEFAULT_MAX_GOAL_ROUNDS,
  SECTION_HEADINGS,
  emptyFields,
  incompleteFields,
  parseContract,
  parseMaxGoalRounds,
  renderObjective,
  singleLine,
} from './contract.ts';
import type { GoalContract } from './contract.ts';
import { conductInterview } from './interview.ts';

/** 命令 handler 需要的服务面（结构化，便于测试注入与软取）。 */
export interface GuidedGoalContext {
  readonly get?: ((key: string) => unknown) | undefined;
  readonly goals?: GoalService | undefined;
  readonly userQuestions?: UserQuestionService | undefined;
}

/** 与 /goal 一致的「已有目标」错误文案（逐字对齐 dsh-goal 命令）。 */
export function goalExistsMessage(phase: string): string {
  return `A goal is already ${phase}. Use /goal edit <objective> to change it or /goal clear before replacing it.`;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failure(text: string): CommandResult {
  return { kind: 'error', text };
}

function resolveService<T>(
  ctx: GuidedGoalContext,
  key: 'goals' | 'userQuestions',
): T | undefined {
  const fromGet = typeof ctx.get === 'function' ? ctx.get(key) : undefined;
  const candidate = fromGet ?? ctx[key];
  return candidate as T | undefined;
}

const PASTE_HINT =
  '可以直接粘贴 5 段契约（## Objective / ## Success criteria / ## Verification / ## Boundaries / ## Stop conditions）后重试。';

/** 把访谈/解析结果渲染成命令成功的摘要文本。 */
export function buildSummary(
  contract: GoalContract,
  created: GoalView,
  maxGoalRounds: number,
): string {
  const lines: string[] = [];
  lines.push(
    `已创建目标 ${created.id}（轮数上限 ${created.maxGoalRounds ?? maxGoalRounds} 轮，activation=${created.activation}）。`,
  );
  const incomplete = incompleteFields(contract);
  if (incomplete.length > 0) {
    const names = incomplete
      .map((field) => SECTION_HEADINGS[field])
      .join(' / ');
    lines.push(
      `注意：契约不完整（缺 ${names}），模型可能自行判定完成；可用 /goal edit <objective> 补全后再执行。`,
    );
  }
  const objectiveText = renderObjective(contract, maxGoalRounds);
  lines.push(
    '',
    '目标契约 objective（已写入 goal）：',
    '```markdown',
    objectiveText,
    '```',
  );
  if (emptyFields(contract).length > 0) {
    const names = emptyFields(contract)
      .map((field) => SECTION_HEADINGS[field])
      .join(' / ');
    lines.push('', `已按「未指定」填入的段：${names}。`);
  }
  lines.push(
    '',
    '下一轮空闲时 goal-round-driver 会自动开始；用 /goal 查看状态，/goal pause 暂停，/goal clear 清除。',
  );
  return lines.join('\n');
}

/**
 * 执行 `/guided-goal [<rough objective>]`。
 *
 * 错误一律走 `{kind:'error', text}`：服务缺失、访谈取消、已有进行中的目标、
 * goals.create 失败都会返回可读中文（「已有目标」逐字对齐 /goal）。
 */
export async function executeGuidedGoalCommand(
  ctx: GuidedGoalContext,
  invocation: CommandInvocation,
): Promise<CommandResult> {
  const goals = resolveService<GoalService>(ctx, 'goals');
  if (goals === undefined) {
    return failure(
      'goals 服务不可用：当前 dsh 实例未加载 goal 子系统，无法创建目标。',
    );
  }

  const agent = invocation.agent;
  let existing: GoalView | undefined;
  try {
    existing = goals.get(agent);
  } catch (error) {
    return failure(`/guided-goal 创建目标失败：${errorMessage(error)}`);
  }
  if (existing !== undefined && existing.phase !== 'complete') {
    return failure(goalExistsMessage(existing.phase));
  }

  const raw = invocation.rawInput.trim();
  const pasted = parseContract(raw);
  let contract: GoalContract;
  let maxGoalRounds: number;
  if (pasted !== undefined) {
    contract = pasted;
    maxGoalRounds = parseMaxGoalRounds(raw) ?? DEFAULT_MAX_GOAL_ROUNDS;
  } else {
    const userQuestions = resolveService<UserQuestionService>(
      ctx,
      'userQuestions',
    );
    if (userQuestions === undefined) {
      return failure(`userQuestions 服务不可用：无法进行访谈。${PASTE_HINT}`);
    }
    const hasObjective = singleLine(raw).length > 0;
    let outcome;
    try {
      outcome = await conductInterview(
        {
          ask: (request) => userQuestions.ask(request),
          agent,
          ...(invocation.signal === undefined
            ? {}
            : { signal: invocation.signal }),
        },
        hasObjective,
        singleLine(raw),
      );
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ASK_ABORTED') return failure('访谈已取消，未创建目标。');
      if (code === 'NO_PROVIDER') {
        return failure(
          `访谈无法进行：没有可用的交互式提问界面（userQuestions 无应答者）。${PASTE_HINT}`,
        );
      }
      return failure(`访谈失败：${errorMessage(error)}`);
    }
    const objective = singleLine(outcome.objective ?? '');
    if (objective.length === 0) {
      return failure(
        '未提供目标描述：请重新运行 /guided-goal <一句话目标>，或在第一题里填写目标。',
      );
    }
    contract = {
      objective,
      successCriteria: outcome.successCriteria,
      verification: outcome.verification,
      boundaries: outcome.boundaries,
      stopConditions: outcome.stopConditions,
    };
    maxGoalRounds = outcome.maxGoalRounds;
  }

  const objectiveText = renderObjective(contract, maxGoalRounds);
  let created: GoalView;
  try {
    const request: CreateGoalRequest = {
      objective: objectiveText,
      maxGoalRounds,
    };
    created = goals.create(agent, request);
  } catch (error) {
    if (errorCode(error) === 'GOAL_ALREADY_EXISTS') {
      let phase = 'running';
      try {
        phase = goals.get(agent)?.phase ?? phase;
      } catch {
        // 读不到 phase 时沿用兜底文案里的占位词
      }
      return failure(goalExistsMessage(phase));
    }
    return failure(`/guided-goal 创建目标失败：${errorMessage(error)}`);
  }

  return {
    kind: 'success',
    text: buildSummary(contract, created, maxGoalRounds),
  };
}

/** 5 段标题清单（供文档与测试引用）。 */
export const CONTRACT_SECTION_HEADINGS = CONTRACT_FIELDS.map(
  (field) => SECTION_HEADINGS[field],
);
