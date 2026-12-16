import { describe, expect, it, vi } from 'vitest';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionAnswerItem,
} from '@deepseek-ai/dsh-user-questions';
import {
  answerItems,
  answerText,
  conductInterview,
  interviewQuestions,
  parseBudgetAnswer,
  toAskItem,
} from './interview.ts';
import type { InterviewQuestion } from './interview.ts';
import { DEFAULT_MAX_GOAL_ROUNDS } from './contract.ts';

const AGENT = {} as never;

function answerItem(
  overrides: Partial<AskUserQuestionAnswerItem> = {},
): AskUserQuestionAnswerItem {
  return { id: 'success', selected: [], ...overrides };
}

describe('dsh-guided-goal/interview', () => {
  it('无命令参数时问 6 题，有目标描述时跳过 Objective 题', () => {
    const withObjective = interviewQuestions(true);
    expect(withObjective.map((q) => q.id)).toEqual([
      'success',
      'verification',
      'budget',
      'boundaries',
      'stop',
    ]);
    const withoutObjective = interviewQuestions(false);
    expect(withoutObjective.map((q) => q.id)).toEqual([
      'objective',
      'success',
      'verification',
      'budget',
      'boundaries',
      'stop',
    ]);
    expect(
      withObjective.every((q) => q.question.length > 0 && q.header.length > 0),
    ).toBe(true);
  });

  it('转成 AskUserQuestionItem 时保留选项与多选标记', () => {
    const options: InterviewQuestion = {
      id: 'budget',
      header: '轮数上限',
      question: '几轮？',
      detail: '默认 8',
      options: [{ label: '8' }],
      multiSelect: false,
    };
    const askItem = toAskItem(options);
    expect(askItem).toMatchObject({
      id: 'budget',
      header: '轮数上限',
      options: [{ label: '8' }],
      multiSelect: false,
    });
    expect(toAskItem(interviewQuestions(false)[0]).options).toBeUndefined();
  });

  it('合并选中项与自定义文本并去重', () => {
    const item = answerItem({
      selected: ['现有测试全部通过', '列出的改动已全部落盘且符合约定'],
      custom: '输出里包含 PASS；README 已更新\n现有测试全部通过',
    });
    expect(answerItems(item)).toEqual([
      '现有测试全部通过',
      '列出的改动已全部落盘且符合约定',
      '输出里包含 PASS',
      'README 已更新',
    ]);
    expect(answerText(item)).toBe(
      '现有测试全部通过；列出的改动已全部落盘且符合约定；输出里包含 PASS；README 已更新',
    );
    expect(answerItems(undefined)).toEqual([]);
    expect(answerItems(answerItem({ custom: '   ' }))).toEqual([]);
  });

  it('解析轮数回答并夹到合法区间', () => {
    expect(parseBudgetAnswer('12')).toBe(12);
    expect(parseBudgetAnswer('最多 16 轮')).toBe(16);
    expect(parseBudgetAnswer('9999')).toBe(1000);
    expect(parseBudgetAnswer('0')).toBeUndefined();
    expect(parseBudgetAnswer('随便')).toBeUndefined();
  });

  it('每道题单独发起一次 ask，并把答案汇总成访谈结果', async () => {
    const answers: Record<string, AskUserQuestionAnswer> = {
      objective: {
        answers: [
          { id: 'objective', selected: [], custom: '给 foo 加 --json 输出' },
        ],
      },
      success: {
        answers: [
          {
            id: 'success',
            selected: ['现有测试全部通过'],
            custom: 'README 已更新',
          },
        ],
      },
      verification: {
        answers: [{ id: 'verification', selected: ['运行 pnpm test'] }],
      },
      budget: { answers: [{ id: 'budget', selected: ['12'] }] },
      boundaries: {
        answers: [{ id: 'boundaries', selected: ['不要改动无关文件'] }],
      },
      stop: { answers: [{ id: 'stop', selected: ['达到轮数上限'] }] },
    };
    const ask = vi.fn(async (request: { questions: Array<{ id: string }> }) => {
      const question = request.questions[0];
      expect(request.questions).toHaveLength(1);
      return answers[question.id] ?? { answers: [] };
    });
    const outcome = await conductInterview({ ask, agent: AGENT }, false, '');
    expect(ask).toHaveBeenCalledTimes(6);
    expect(outcome).toEqual({
      objective: '给 foo 加 --json 输出',
      successCriteria: ['现有测试全部通过', 'README 已更新'],
      verification: ['运行 pnpm test'],
      boundaries: ['不要改动无关文件'],
      stopConditions: ['达到轮数上限'],
      maxGoalRounds: 12,
    });
  });

  it('有目标描述时保留命令参数，轮数留空回落到默认 8', async () => {
    const ask = vi.fn(async () => ({
      answers: [{ id: 'budget', selected: [] as string[] }],
    }));
    const outcome = await conductInterview(
      { ask, agent: AGENT },
      true,
      '  给 foo 加 --json 输出  ',
    );
    expect(ask).toHaveBeenCalledTimes(5);
    expect(outcome.objective).toBe('给 foo 加 --json 输出');
    expect(outcome.maxGoalRounds).toBe(DEFAULT_MAX_GOAL_ROUNDS);
    expect(outcome.successCriteria).toEqual([]);
  });

  it('把取消错误透传给调用方', async () => {
    const abort = Object.assign(new Error('aborted'), { code: 'ASK_ABORTED' });
    const ask = vi.fn(async () => {
      throw abort;
    });
    await expect(
      conductInterview({ ask, agent: AGENT }, true, '目标'),
    ).rejects.toBe(abort);
  });
});
