import { describe, expect, it } from 'vitest';
import {
  CONTRACT_FIELDS,
  DEFAULT_MAX_GOAL_ROUNDS,
  MAX_GOAL_ROUNDS,
  SECTION_HEADINGS,
  UNSET_BULLET,
  budgetLine,
  clampMaxGoalRounds,
  emptyFields,
  incompleteFields,
  parseContract,
  parseMaxGoalRounds,
  renderObjective,
  singleLine,
} from './contract.ts';
import type { GoalContract } from './contract.ts';

function contract(overrides: Partial<GoalContract> = {}): GoalContract {
  return {
    objective: '给 foo 加 --json 输出',
    successCriteria: ['pnpm test 通过', 'README 记录 --json'],
    verification: ['运行 pnpm test'],
    boundaries: ['不要改动无关文件'],
    stopConditions: ['同一阻塞连续 3 轮无进展'],
    ...overrides,
  };
}

describe('dsh-guided-goal/contract', () => {
  it('按固定顺序渲染 5 段目标契约', () => {
    const text = renderObjective(contract(), 12);
    const positions = CONTRACT_FIELDS.map((field) =>
      text.indexOf(`## ${SECTION_HEADINGS[field]}`),
    );
    expect(positions.every((pos) => pos >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(text).toContain('## Objective\n- 给 foo 加 --json 输出');
    expect(text).toContain(
      '## Success criteria\n- pnpm test 通过\n- README 记录 --json',
    );
    expect(text).toContain('## Verification\n- 运行 pnpm test');
    expect(text).toContain('## Boundaries\n- 不要改动无关文件');
  });

  it('把轮数预算写进 Stop conditions 末尾', () => {
    const text = renderObjective(contract(), 12);
    expect(text).toContain(
      `## Stop conditions\n- 同一阻塞连续 3 轮无进展\n- ${budgetLine(12)}`,
    );
    expect(text).toContain('maxGoalRounds=12');
  });

  it('缺项段落渲染为占位 bullet', () => {
    const text = renderObjective(
      contract({ boundaries: [], stopConditions: [] }),
      8,
    );
    expect(text).toContain(`## Boundaries\n${UNSET_BULLET}`);
    expect(text).toContain(`## Stop conditions\n- ${budgetLine(8)}`);
  });

  it('渲染结果可无损回读为契约', () => {
    const source = contract({
      boundaries: [],
      stopConditions: ['出现权限缺口时停下'],
    });
    const parsed = parseContract(renderObjective(source, 8));
    expect(parsed).toBeDefined();
    expect(parsed?.objective).toBe(source.objective);
    expect(parsed?.successCriteria).toEqual(source.successCriteria);
    expect(parsed?.verification).toEqual(source.verification);
    expect(parsed?.boundaries).toEqual([]);
    expect(parsed?.stopConditions).toEqual([
      ...source.stopConditions,
      budgetLine(8),
    ]);
    expect(parseMaxGoalRounds(renderObjective(source, 8))).toBe(8);
  });

  it('缺任一标题或有标题无 Objective 时解析失败', () => {
    const text = renderObjective(contract(), 8);
    expect(parseContract(text.replace('## Boundaries\n', ''))).toBeUndefined();
    expect(
      parseContract(
        '## Objective\n- (未指定)\n\n' +
          text.replace(/## Objective\n[^\n]*\n\n?/u, ''),
      ),
    ).toBeUndefined();
    expect(parseContract('完全没有结构的一段话')).toBeUndefined();
  });

  it('解析容忍编号、续行与纯段落写法', () => {
    const text = [
      '## Objective',
      '- 给 foo 加 --json 输出，',
      '  并记录到 README',
      '## Success criteria',
      '1. pnpm test 通过',
      '2. README 记录 --json',
      '## Verification',
      '运行 pnpm test 并人工检查输出',
      '## Boundaries',
      '不要改动无关文件',
      '## Stop conditions',
      '- 出现权限缺口时停下',
    ].join('\n');
    const parsed = parseContract(text);
    expect(parsed?.objective).toBe('给 foo 加 --json 输出， 并记录到 README');
    expect(parsed?.successCriteria).toEqual([
      'pnpm test 通过',
      'README 记录 --json',
    ]);
    expect(parsed?.verification).toEqual(['运行 pnpm test 并人工检查输出']);
    expect(parsed?.boundaries).toEqual(['不要改动无关文件']);
    expect(parsed?.stopConditions).toEqual(['出现权限缺口时停下']);
  });

  it('从文本里读轮数上限并拒绝非法值', () => {
    expect(parseMaxGoalRounds('maxGoalRounds=12')).toBe(12);
    expect(parseMaxGoalRounds('预算：最多 16 轮')).toBe(16);
    expect(parseMaxGoalRounds('上限：12 轮')).toBe(12);
    expect(parseMaxGoalRounds('不超过 5 轮')).toBe(5);
    expect(parseMaxGoalRounds('maxGoalRounds=0')).toBeUndefined();
    expect(parseMaxGoalRounds('没有提到轮数')).toBeUndefined();
    expect(parseMaxGoalRounds('maxGoalRounds=9999')).toBe(MAX_GOAL_ROUNDS);
  });

  it('只在成功标准或验证方式缺失时报告契约不完整', () => {
    expect(incompleteFields(contract())).toEqual([]);
    expect(incompleteFields(contract({ successCriteria: [] }))).toEqual([
      'successCriteria',
    ]);
    expect(incompleteFields(contract({ verification: [] }))).toEqual([
      'verification',
    ]);
    expect(incompleteFields(contract({ boundaries: [] }))).toEqual([]);
    expect(
      emptyFields(contract({ boundaries: [], stopConditions: [] })),
    ).toEqual(['boundaries', 'stopConditions']);
  });

  it('夹紧轮数上限并默认 8 轮', () => {
    expect(DEFAULT_MAX_GOAL_ROUNDS).toBe(8);
    expect(clampMaxGoalRounds(12)).toBe(12);
    expect(clampMaxGoalRounds(MAX_GOAL_ROUNDS + 1)).toBe(MAX_GOAL_ROUNDS);
    expect(clampMaxGoalRounds(0)).toBeUndefined();
    expect(clampMaxGoalRounds(1.5)).toBeUndefined();
    expect(clampMaxGoalRounds(-3)).toBeUndefined();
  });

  it('把多行文本折叠成单行', () => {
    expect(singleLine('  给 foo\n加 --json\t输出  ')).toBe(
      '给 foo 加 --json 输出',
    );
  });
});
