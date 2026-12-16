import { describe, expect, it, vi } from 'vitest';
import type { CommandInvocation } from '@deepseek-ai/dsh-commands';
import type { GoalService, GoalView } from '@deepseek-ai/dsh-goal';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionRequest,
  UserQuestionService,
} from '@deepseek-ai/dsh-user-questions';
import { executeGuidedGoalCommand, goalExistsMessage } from './command.ts';
import type { GuidedGoalContext } from './command.ts';
import { renderObjective } from './contract.ts';
import type { GoalContract } from './contract.ts';

const AGENT = {} as never;

function contract(overrides: Partial<GoalContract> = {}): GoalContract {
  return {
    objective: '给 foo 加 --json 输出',
    successCriteria: ['pnpm test 通过'],
    verification: ['运行 pnpm test'],
    boundaries: ['不要改动无关文件'],
    stopConditions: ['同一阻塞连续 3 轮无进展'],
    ...overrides,
  };
}

function invocation(rawInput: string): CommandInvocation {
  return {
    commandId: 'cmd-1' as CommandInvocation['commandId'],
    agent: AGENT,
    rawInput,
    attachments: [],
    signal: new AbortController().signal,
  };
}

function goalView(overrides: Partial<GoalView> = {}): GoalView {
  return {
    id: 'goal-1' as GoalView['id'],
    revision: 1,
    objective: 'objective',
    phase: 'active',
    maxGoalRounds: 8,
    roundsStarted: 0,
    createdAt: 0,
    updatedAt: 0,
    activation: 'armed',
    ...overrides,
  };
}

function goalsStub(
  options: { existing?: GoalView; createError?: unknown } = {},
) {
  const create = vi.fn(
    (
      _agent: unknown,
      request: { objective: string; maxGoalRounds?: number },
    ) => {
      if (options.createError !== undefined) throw options.createError;
      return goalView({
        objective: request.objective,
        maxGoalRounds: request.maxGoalRounds ?? 8,
      });
    },
  );
  const get = vi.fn(() => options.existing);
  const service = { get, create } as unknown as GoalService;
  return { service, get, create };
}

function askStub(
  handler: (request: AskUserQuestionRequest) => Promise<AskUserQuestionAnswer>,
) {
  const ask = vi.fn(handler);
  return { service: { ask } as unknown as UserQuestionService, ask };
}

function context(parts: Partial<GuidedGoalContext> = {}): GuidedGoalContext {
  return { ...parts };
}

const ANSWER_BY_ID: Record<string, AskUserQuestionAnswer> = {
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

describe('dsh-guided-goal/command', () => {
  it('输入已含 5 段契约时跳过访谈直接创建目标', async () => {
    const goals = goalsStub();
    const text = renderObjective(contract(), 12);
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service }),
      invocation(text),
    );
    expect(result.kind).toBe('success');
    expect(result.kind === 'success' && result.text).toContain(
      '已创建目标 goal-1',
    );
    expect(result.kind === 'success' && result.text).toContain(
      '轮数上限 12 轮',
    );
    expect(result.kind === 'success' && result.text).toContain(
      '下一轮空闲时 goal-round-driver 会自动开始',
    );
    expect(goals.create).toHaveBeenCalledTimes(1);
    expect(goals.create).toHaveBeenCalledWith(AGENT, {
      objective: text,
      maxGoalRounds: 12,
    });
  });

  it('5 段契约未写轮数时使用默认 8 轮', async () => {
    const goals = goalsStub();
    const text = renderObjective(contract({ stopConditions: [] }), 8).replace(
      /\n- 轮数上限[^\n]*/u,
      '',
    );
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service }),
      invocation(text),
    );
    expect(result.kind).toBe('success');
    expect(goals.create).toHaveBeenCalledWith(
      AGENT,
      expect.objectContaining({ maxGoalRounds: 8 }),
    );
  });

  it('无输入时走 6 题访谈并创建目标', async () => {
    const goals = goalsStub();
    const ask = askStub(
      async (request) =>
        ANSWER_BY_ID[request.questions[0].id] ?? { answers: [] },
    );
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service, userQuestions: ask.service }),
      invocation(''),
    );
    expect(ask.ask).toHaveBeenCalledTimes(6);
    for (const call of ask.ask.mock.calls) {
      expect(call[0].questions).toHaveLength(1);
      expect(call[0].agent).toBe(AGENT);
    }
    expect(result.kind).toBe('success');
    expect(goals.create).toHaveBeenCalledTimes(1);
    const request = goals.create.mock.calls[0][1];
    expect(request.maxGoalRounds).toBe(12);
    expect(request.objective).toContain(
      '## Objective\n- 给 foo 加 --json 输出',
    );
    expect(request.objective).toContain(
      '## Success criteria\n- 现有测试全部通过\n- README 已更新',
    );
    expect(request.objective).toContain('## Verification\n- 运行 pnpm test');
    expect(request.objective).toContain('## Boundaries\n- 不要改动无关文件');
    expect(request.objective).toContain(
      '## Stop conditions\n- 达到轮数上限\n- 轮数上限：12 轮',
    );
    expect(result.kind === 'success' && result.text).toContain(
      '已创建目标 goal-1',
    );
  });

  it('有目标描述时跳过 Objective 题，只问 5 题', async () => {
    const goals = goalsStub();
    const ask = askStub(async () => ({ answers: [] }));
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service, userQuestions: ask.service }),
      invocation('  给 bar 加冒烟测试  '),
    );
    expect(ask.ask).toHaveBeenCalledTimes(5);
    expect(result.kind).toBe('success');
    const request = goals.create.mock.calls[0][1];
    expect(request.maxGoalRounds).toBe(8);
    expect(request.objective).toContain('## Objective\n- 给 bar 加冒烟测试');
  });

  it('已有进行中的目标时直接报错，不发起访谈也不创建目标', async () => {
    const goals = goalsStub({ existing: goalView({ phase: 'paused' }) });
    const ask = askStub(async () => ({ answers: [] }));
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service, userQuestions: ask.service }),
      invocation('给 foo 加 --json 输出'),
    );
    expect(result).toEqual({
      kind: 'error',
      text: goalExistsMessage('paused'),
    });
    expect(ask.ask).not.toHaveBeenCalled();
    expect(goals.create).not.toHaveBeenCalled();
  });

  it('已有 complete 目标时允许替换', async () => {
    const goals = goalsStub({ existing: goalView({ phase: 'complete' }) });
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service }),
      invocation(renderObjective(contract(), 8)),
    );
    expect(result.kind).toBe('success');
    expect(goals.create).toHaveBeenCalledTimes(1);
  });

  it('goals 服务缺失时返回明确错误', async () => {
    const result = await executeGuidedGoalCommand(
      context(),
      invocation('目标'),
    );
    expect(result.kind).toBe('error');
    expect(result.kind === 'error' && result.text).toContain(
      'goals 服务不可用',
    );
  });

  it('userQuestions 缺失时返回错误并提示可粘贴 5 段契约', async () => {
    const goals = goalsStub();
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service }),
      invocation('目标'),
    );
    expect(result.kind).toBe('error');
    expect(result.kind === 'error' && result.text).toContain(
      'userQuestions 服务不可用',
    );
    expect(result.kind === 'error' && result.text).toContain('5 段契约');
    expect(goals.create).not.toHaveBeenCalled();
  });

  it('访谈取消时返回取消文案', async () => {
    const goals = goalsStub();
    const ask = askStub(async () => {
      throw Object.assign(new Error('aborted'), { code: 'ASK_ABORTED' });
    });
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service, userQuestions: ask.service }),
      invocation('目标'),
    );
    expect(result).toEqual({ kind: 'error', text: '访谈已取消，未创建目标。' });
    expect(goals.create).not.toHaveBeenCalled();
  });

  it('无交互提问界面时返回明确错误', async () => {
    const goals = goalsStub();
    const ask = askStub(async () => {
      throw Object.assign(new Error('no provider'), { code: 'NO_PROVIDER' });
    });
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service, userQuestions: ask.service }),
      invocation('目标'),
    );
    expect(result.kind).toBe('error');
    expect(result.kind === 'error' && result.text).toContain('访谈无法进行');
  });

  it('goals.create 抛 GOAL_ALREADY_EXISTS 时给出 /goal 同款文案', async () => {
    const goals = goalsStub({
      createError: Object.assign(new Error('exists'), {
        code: 'GOAL_ALREADY_EXISTS',
      }),
    });
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service }),
      invocation(renderObjective(contract(), 8)),
    );
    expect(result.kind).toBe('error');
    expect(result.kind === 'error' && result.text).toMatch(
      /^A goal is already /u,
    );
  });

  it('goals.create 抛其他错误时带出原因', async () => {
    const goals = goalsStub({ createError: new Error('boom') });
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service }),
      invocation(renderObjective(contract(), 8)),
    );
    expect(result).toEqual({
      kind: 'error',
      text: '/guided-goal 创建目标失败：boom',
    });
  });

  it('缺成功标准或验证方式时在摘要中提示契约不完整', async () => {
    const goals = goalsStub();
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service }),
      invocation(
        renderObjective(contract({ successCriteria: [], verification: [] }), 8),
      ),
    );
    expect(result.kind).toBe('success');
    expect(result.kind === 'success' && result.text).toContain(
      '契约不完整（缺 Success criteria / Verification）',
    );
    expect(result.kind === 'success' && result.text).toContain(
      '模型可能自行判定完成',
    );
  });

  it('目标描述为空且第一题也没填时拒绝创建', async () => {
    const goals = goalsStub();
    const ask = askStub(async () => ({ answers: [] }));
    const result = await executeGuidedGoalCommand(
      context({ goals: goals.service, userQuestions: ask.service }),
      invocation(''),
    );
    expect(result.kind).toBe('error');
    expect(result.kind === 'error' && result.text).toContain('未提供目标描述');
    expect(goals.create).not.toHaveBeenCalled();
  });

  it('可以从 ctx.get 软取服务', async () => {
    const goals = goalsStub();
    const ctx: GuidedGoalContext = {
      get: (key) => (key === 'goals' ? goals.service : undefined),
    };
    const result = await executeGuidedGoalCommand(
      ctx,
      invocation(renderObjective(contract(), 8)),
    );
    expect(result.kind).toBe('success');
    expect(goals.create).toHaveBeenCalledTimes(1);
  });
});
