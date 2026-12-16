/**
 * 宿主侧结构化访谈：把模糊需求问成 5 段目标契约所需的素材。
 *
 * 所有问答都走 `ctx.userQuestions.ask`（宿主权限，工具结果不是 `{kind:'user'}` 消息），
 * 一次只问一个问题，用户随时可以取消（AbortSignal → ASK_ABORTED）。
 */

import type { CommandInvocation } from '@deepseek-ai/dsh-commands';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionAnswerItem,
  AskUserQuestionItem,
  AskUserQuestionOption,
  AskUserQuestionRequest,
} from '@deepseek-ai/dsh-user-questions';
import {
  clampMaxGoalRounds,
  DEFAULT_MAX_GOAL_ROUNDS,
  singleLine,
} from './contract.ts';

/** 访谈题目标识。 */
export type InterviewQuestionId =
  'objective' | 'success' | 'verification' | 'budget' | 'boundaries' | 'stop';

/** 一道访谈问题（与 AskUserQuestionItem 一一对应）。 */
export interface InterviewQuestion {
  readonly id: InterviewQuestionId;
  readonly header: string;
  readonly question: string;
  readonly detail: string;
  readonly options?: AskUserQuestionOption[];
  readonly multiSelect?: boolean;
}

/** 访谈答案汇总（objective 为 undefined 表示沿用命令参数）。 */
export interface InterviewOutcome {
  readonly objective: string | undefined;
  readonly successCriteria: readonly string[];
  readonly verification: readonly string[];
  readonly boundaries: readonly string[];
  readonly stopConditions: readonly string[];
  readonly maxGoalRounds: number;
}

const OBJECTIVE_QUESTION: InterviewQuestion = {
  id: 'objective',
  header: '目标',
  question: '你要达成的目标是什么？用一两句话写清楚要完成的结果。',
  detail: '这句话会成为目标契约的 Objective 段；写最终结果，不写过程。',
};

const SUCCESS_QUESTION: InterviewQuestion = {
  id: 'success',
  header: '成功标准',
  question: '怎样算做完了？列出可判定的成功标准（可多选，也可自己写）。',
  detail: '每条都应是「是/否」可判定的；尽量带具体文字、文件路径或现象。',
  options: [
    { label: '现有测试全部通过', description: '既有测试套件不回归' },
    {
      label: '列出的改动已全部落盘且符合约定',
      description: '文件存在、内容符合项目规范',
    },
    {
      label: '指定命令输出符合预期',
      description: '命令成功退出且输出包含预期结果',
    },
  ],
  multiSelect: true,
};

const VERIFICATION_QUESTION: InterviewQuestion = {
  id: 'verification',
  header: '验证方式',
  question: '完成后用什么方式验证？写明要跑的确切命令或检查步骤。',
  detail: '只有能实际执行的验证才算数；写确切命令、路径或人工检查项。',
  options: [
    { label: '运行 pnpm test', description: '执行测试套件并查看结果' },
    {
      label: '运行 pnpm lint 与 pnpm typecheck',
      description: '静态检查与类型检查',
    },
    { label: '人工逐项核对成功标准', description: '按清单逐条检查并记录证据' },
  ],
  multiSelect: true,
};

const BUDGET_QUESTION: InterviewQuestion = {
  id: 'budget',
  header: '轮数上限',
  question: '最多允许自动续跑多少轮？达到上限就停止并汇报（默认 8）。',
  detail:
    '每轮是目标执行的一次自动延续；多步骤任务可给 12–16，也可以自己填数字。',
  options: [
    { label: '4', description: '小改动，预计 4 轮内完成' },
    { label: '8', description: '默认值，大多数任务' },
    { label: '12', description: '多步骤任务' },
    { label: '16', description: '较大的多文件任务' },
  ],
  multiSelect: false,
};

const BOUNDARIES_QUESTION: InterviewQuestion = {
  id: 'boundaries',
  header: '范围边界',
  question: '哪些事不能做、哪些文件或模块不能碰？（可多选，也可自己写）',
  detail: '明确的禁止项能防止目标跑偏；没有就留空跳过。',
  options: [
    { label: '不要改动无关文件', description: '只改与目标直接相关的文件' },
    { label: '不要提交、推送或创建分支', description: 'git 写操作留给用户' },
    { label: '不要引入新的第三方依赖', description: '只用现有依赖' },
  ],
  multiSelect: true,
};

const STOP_QUESTION: InterviewQuestion = {
  id: 'stop',
  header: '停止条件',
  question: '出现什么情况应该停下来向你汇报，而不是继续尝试？',
  detail: '例如同一错误连续多轮复现、需要新权限、需要你拍板取舍。',
  options: [
    {
      label: '同一阻塞连续 3 轮无进展',
      description: '连续 3 轮没有新信息就停下汇报',
    },
    {
      label: '需要新增权限或你拍板',
      description: '超出授权或存在取舍时停下询问',
    },
    { label: '达到轮数上限', description: '预算耗尽时停止并回报（总会追加）' },
  ],
  multiSelect: true,
};

/** 按是否已有命令参数决定问 5 题还是 6 题（有目标描述时跳过 Objective 题）。 */
export function interviewQuestions(hasObjective: boolean): InterviewQuestion[] {
  const questions: InterviewQuestion[] = [];
  if (!hasObjective) questions.push(OBJECTIVE_QUESTION);
  questions.push(
    SUCCESS_QUESTION,
    VERIFICATION_QUESTION,
    BUDGET_QUESTION,
    BOUNDARIES_QUESTION,
    STOP_QUESTION,
  );
  return questions;
}

/** 把一道访谈题目转成 AskUserQuestionItem。 */
export function toAskItem(question: InterviewQuestion): AskUserQuestionItem {
  const item: AskUserQuestionItem = {
    id: question.id,
    header: question.header,
    question: question.question,
    detail: question.detail,
  };
  if (question.options !== undefined) {
    item.options = question.options;
    item.multiSelect = question.multiSelect === true;
  }
  return item;
}

/** 把一条答案拆成若干条目：选中项 + 自定义文本（按换行/分号拆分），去空去重保持顺序。 */
export function answerItems(
  answer: AskUserQuestionAnswerItem | undefined,
): string[] {
  if (answer === undefined) return [];
  const raw: string[] = [...answer.selected];
  if (answer.custom !== undefined && answer.custom.trim().length > 0) {
    raw.push(...answer.custom.split(/[\n；;]+/u));
  }
  const seen = new Set<string>();
  const items: string[] = [];
  for (const piece of raw) {
    const text = singleLine(piece);
    if (text.length === 0 || seen.has(text)) continue;
    seen.add(text);
    items.push(text);
  }
  return items;
}

/** 一条答案的展示文本：选中项与自定义文本以「；」连接。 */
export function answerText(
  answer: AskUserQuestionAnswerItem | undefined,
): string {
  return answerItems(answer).join('；');
}

/** 从轮数回答里读第一个整数并夹到合法区间；读不到返回 undefined。 */
export function parseBudgetAnswer(text: string): number | undefined {
  const match = /\d+/u.exec(text);
  if (match === null) return undefined;
  return clampMaxGoalRounds(Number(match[0]));
}

/** 访谈依赖（可注入以便测试）。 */
export interface InterviewContext {
  readonly ask: (
    request: AskUserQuestionRequest,
  ) => Promise<AskUserQuestionAnswer>;
  readonly agent: CommandInvocation['agent'];
  readonly signal?: AbortSignal;
}

/**
 * 逐题发起访谈并汇总结果。一次只问一题：每题单独调用一次 ask，
 * 用户取消时 ask 抛出 ASK_ABORTED 由调用方处理。
 */
export async function conductInterview(
  context: InterviewContext,
  hasObjective: boolean,
  initialObjective: string,
): Promise<InterviewOutcome> {
  let objective: string | undefined = hasObjective
    ? singleLine(initialObjective)
    : undefined;
  let successCriteria: string[] = [];
  let verification: string[] = [];
  let boundaries: string[] = [];
  let stopConditions: string[] = [];
  let maxGoalRounds: number | undefined;

  for (const question of interviewQuestions(hasObjective)) {
    const request: AskUserQuestionRequest = {
      questions: [toAskItem(question)],
      agent: context.agent,
    };
    if (context.signal !== undefined) request.signal = context.signal;
    const answer = await context.ask(request);
    const item = answer.answers[0];
    switch (question.id) {
      case 'objective': {
        const text = answerText(item);
        if (text.length > 0) objective = text;
        break;
      }
      case 'success':
        successCriteria = answerItems(item);
        break;
      case 'verification':
        verification = answerItems(item);
        break;
      case 'boundaries':
        boundaries = answerItems(item);
        break;
      case 'stop':
        stopConditions = answerItems(item);
        break;
      case 'budget':
        maxGoalRounds = parseBudgetAnswer(answerText(item));
        break;
    }
  }

  return {
    objective,
    successCriteria,
    verification,
    boundaries,
    stopConditions,
    maxGoalRounds: maxGoalRounds ?? DEFAULT_MAX_GOAL_ROUNDS,
  };
}
