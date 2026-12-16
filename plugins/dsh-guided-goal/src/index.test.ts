import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type {
  CommandDefinition,
  CommandInvocation,
} from '@deepseek-ai/dsh-commands';
import type { GoalView } from '@deepseek-ai/dsh-goal';
import {
  COMMAND_DESCRIPTION,
  COMMAND_HINT,
  COMMAND_NAME,
  apply,
  definitionId,
  inject,
  name,
} from './index.ts';
import { renderObjective } from './contract.ts';
import type { GoalContract } from './contract.ts';

const CONTRACT: GoalContract = {
  objective: '给 foo 加 --json 输出',
  successCriteria: ['pnpm test 通过'],
  verification: ['运行 pnpm test'],
  boundaries: [],
  stopConditions: [],
};

function goalView(objective: string): GoalView {
  return {
    id: 'goal-9' as GoalView['id'],
    revision: 1,
    objective,
    phase: 'active',
    maxGoalRounds: 8,
    roundsStarted: 0,
    createdAt: 0,
    updatedAt: 0,
    activation: 'armed',
  };
}

interface StubContext {
  definitions: CommandDefinition[];
  disposers: Array<() => void>;
  commands: { register: (definition: CommandDefinition) => () => void };
  effect: (callback: () => (() => void) | void) => void;
  get: (key: string) => unknown;
  goals: {
    get: () => GoalView | undefined;
    create: (
      agent: unknown,
      request: { objective: string; maxGoalRounds?: number },
    ) => GoalView;
  };
}

function stubContext(): StubContext {
  const definitions: CommandDefinition[] = [];
  const disposers: Array<() => void> = [];
  const ctx: StubContext = {
    definitions,
    disposers,
    commands: {
      register: (definition) => {
        definitions.push(definition);
        const dispose = (): void => {
          const index = definitions.indexOf(definition);
          if (index >= 0) definitions.splice(index, 1);
        };
        return dispose;
      },
    },
    effect: (callback) => {
      const cleanup = callback();
      if (typeof cleanup === 'function') disposers.push(cleanup);
    },
    get: (key) => (key === 'goals' ? ctx.goals : undefined),
    goals: {
      get: () => undefined,
      create: (_agent, request) => goalView(request.objective),
    },
  };
  return ctx;
}

function invocation(rawInput: string): CommandInvocation {
  return {
    commandId: 'cmd-1' as CommandInvocation['commandId'],
    agent: {} as never,
    rawInput,
    attachments: [],
    signal: new AbortController().signal,
  };
}

describe('dsh-guided-goal/index', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('apply 输出带 [dsh-guided-goal] 前缀的加载日志', () => {
    const log = vi.spyOn(console, 'log');
    apply(stubContext() as unknown as Context);
    expect(log).toHaveBeenCalledWith('[dsh-guided-goal] plugin loaded');
  });

  it('导出 loader 约定的 name 与 inject', () => {
    expect(name).toBe('dsh-guided-goal');
    expect(inject).toEqual(['commands']);
  });

  it('apply 注册 /guided-goal 命令并声明输入提示', () => {
    const ctx = stubContext();
    apply(ctx as unknown as Context);
    expect(ctx.definitions).toHaveLength(1);
    const definition = ctx.definitions[0];
    expect(definition.name).toBe(COMMAND_NAME);
    expect(definition.name).toBe('guided-goal');
    expect(definition.description).toBe(COMMAND_DESCRIPTION);
    expect(definition.definitionId).toBe('@zhidal/dsh-guided-goal');
    expect(definition.definitionId).toBe(definitionId);
    expect(definition.input).toEqual({ hint: COMMAND_HINT });
    expect(definition.input && 'attachments' in definition.input).toBe(false);
    expect(typeof definition.handler).toBe('function');
  });

  it('卸载时反注册命令', () => {
    const ctx = stubContext();
    apply(ctx as unknown as Context);
    expect(ctx.definitions).toHaveLength(1);
    for (const dispose of ctx.disposers) dispose();
    expect(ctx.definitions).toHaveLength(0);
  });

  it('handler 把调用转交给命令编排并返回结果', async () => {
    const ctx = stubContext();
    const create = vi.fn(
      (
        _agent: unknown,
        request: { objective: string; maxGoalRounds?: number },
      ) => goalView(request.objective),
    );
    ctx.goals = { get: () => undefined, create };
    apply(ctx as unknown as Context);
    const definition = ctx.definitions[0];
    const result = await definition.handler(
      invocation(renderObjective(CONTRACT, 8)),
    );
    expect(result.kind).toBe('success');
    expect(result.kind === 'success' && result.text).toContain(
      '已创建目标 goal-9',
    );
    expect(create).toHaveBeenCalledTimes(1);
  });
});
