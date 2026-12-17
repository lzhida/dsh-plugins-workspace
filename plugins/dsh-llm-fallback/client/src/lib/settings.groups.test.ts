import { describe, expect, it } from 'vitest';

import {
  beginDraft,
  buildMutations,
  groupsValid,
  readSavedSettings,
  type GroupInput,
} from './settings.ts';

const validGroup = (patch: Partial<GroupInput> = {}): GroupInput => ({
  name: 'main',
  displayName: '',
  description: '',
  members: [{ provider: 'openai', model: 'm1' }],
  ...patch,
});

describe('dsh-llm-fallback client settings · groups', () => {
  it('readSavedSettings 宽容归一 groups 原始值(缺字段补空/丢非法条目)', () => {
    const saved = readSavedSettings(
      {
        groups: [
          {
            name: 'main',
            displayName: '主力',
            members: [
              { provider: 'openai', model: 'm1', reasoningEffort: 'high' },
              { provider: 'anthropic', model: 'm2', reasoningEffort: '' },
            ],
          },
          'garbage',
          { name: 42, members: 'nope' },
        ],
      },
      3,
    );
    expect(saved.groups).toEqual([
      {
        name: 'main',
        displayName: '主力',
        description: '',
        members: [
          { provider: 'openai', model: 'm1', reasoningEffort: 'high' },
          { provider: 'anthropic', model: 'm2' },
        ],
      },
      {
        name: '42',
        displayName: '',
        description: '',
        members: [],
      },
    ]);
  });

  it('groupsValid 校验组名规则/唯一/成员非空/禁止引用组名', () => {
    expect(groupsValid([])).toBe(true);
    expect(groupsValid([validGroup()])).toBe(true);
    // 组名可自定义:中文、空格、连字符均可,只有空名/超长/斜杠/控制字符非法
    expect(groupsValid([validGroup({ name: '主力 组-1' })])).toBe(true);
    expect(groupsValid([validGroup({ name: '' })])).toBe(false);
    expect(groupsValid([validGroup({ name: 'bad/name' })])).toBe(false);
    expect(groupsValid([validGroup({ name: 'x'.repeat(65) })])).toBe(false);
    expect(groupsValid([validGroup({ name: 'x'.repeat(64) })])).toBe(true);
    expect(groupsValid([validGroup({ name: '  lead' })])).toBe(false);
    expect(
      groupsValid([
        validGroup({ name: 'a' }),
        validGroup({ name: 'a', members: [{ provider: 'b', model: 'm' }] }),
      ]),
    ).toBe(false);
    expect(groupsValid([validGroup({ members: [] })])).toBe(false);
    expect(
      groupsValid([validGroup({ members: [{ provider: '', model: 'm' }] })]),
    ).toBe(false);
    expect(
      groupsValid([validGroup({ members: [{ provider: 'a', model: '' }] })]),
    ).toBe(false);
    expect(
      groupsValid([
        validGroup({ members: [{ provider: 'main', model: 'm' }] }),
      ]),
    ).toBe(false);
  });

  it('buildMutations 写出 groups set op(省略空可选字段,保留成员顺序与力度)', () => {
    const saved = readSavedSettings(
      {
        groups: [
          {
            name: 'main',
            displayName: ' 主力 ',
            description: '',
            members: [
              { provider: 'openai', model: 'm1' },
              { provider: 'anthropic', model: 'm2', reasoningEffort: 'low' },
            ],
          },
          {
            name: 'solo',
            members: [{ provider: 'openai', model: 'm1' }],
          },
        ],
      },
      1,
    );
    const draft = beginDraft(saved);
    draft.groups[0].members.reverse();
    const ops = buildMutations({ ...saved, groups: draft.groups });
    const groupsOp = ops.find((op) => op.path[0] === 'groups');
    expect(groupsOp?.value).toEqual([
      {
        name: 'main',
        displayName: '主力',
        members: [
          { provider: 'anthropic', model: 'm2', reasoningEffort: 'low' },
          { provider: 'openai', model: 'm1' },
        ],
      },
      {
        name: 'solo',
        members: [{ provider: 'openai', model: 'm1' }],
      },
    ]);
  });
});
