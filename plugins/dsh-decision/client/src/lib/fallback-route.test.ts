import { describe, expect, it } from 'vitest';

import {
  SESSION_MODEL_VALUE,
  buildRouteOptions,
  routeValueOf,
  splitRouteValue,
} from './fallback-route.ts';

const groups = [
  {
    id: 'anthropic',
    models: [
      { id: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
      { id: 'claude-opus-4', name: null },
    ],
  },
  {
    id: 'deepseek',
    models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
  },
];

describe('decision-tools client fallback route', () => {
  it('把 provider/model 拼成下拉 value，空值即会话当前模型', () => {
    expect(routeValueOf('', '')).toBe(SESSION_MODEL_VALUE);
    expect(routeValueOf('deepseek', 'deepseek-chat')).toBe(
      'deepseek/deepseek-chat',
    );
  });

  it('把下拉 value 拆回 provider/model（首个斜杠分割）', () => {
    expect(splitRouteValue('')).toEqual({ provider: '', model: '' });
    expect(splitRouteValue('deepseek/deepseek-chat')).toEqual({
      provider: 'deepseek',
      model: 'deepseek-chat',
    });
    expect(splitRouteValue('provider/model/extra')).toEqual({
      provider: 'provider',
      model: 'model/extra',
    });
    expect(splitRouteValue('bare-model')).toEqual({
      provider: '',
      model: 'bare-model',
    });
  });

  it('构造选项：第一项是会话当前模型，其余按 provider 分组', () => {
    const options = buildRouteOptions(groups, '', '', '会话当前的模型（默认）');
    expect(options[0]).toEqual({
      value: '',
      label: '会话当前的模型（默认）',
    });
    expect(options.map((option) => option.value)).toEqual([
      '',
      'anthropic/claude-sonnet-4',
      'anthropic/claude-opus-4',
      'deepseek/deepseek-chat',
    ]);
    expect(options[1]?.group).toBe('anthropic');
    expect(options[2]?.group).toBe('anthropic');
    expect(options[3]?.group).toBe('deepseek');
    expect(options[2]?.label).toBe('claude-opus-4');
  });

  it('目录里没有的存量值插一条保留项，不丢单', () => {
    const options = buildRouteOptions(
      groups,
      'legacy',
      'legacy-model',
      '会话当前的模型（默认）',
    );
    expect(options[1]).toEqual({
      value: 'legacy/legacy-model',
      label: 'legacy/legacy-model',
    });
    expect(options[1]?.group).toBeUndefined();
  });

  it('存量值已在目录中时不重复插入', () => {
    const options = buildRouteOptions(
      groups,
      'deepseek',
      'deepseek-chat',
      '会话当前的模型（默认）',
    );
    expect(
      options.filter((option) => option.value === 'deepseek/deepseek-chat'),
    ).toHaveLength(1);
    expect(options).toHaveLength(4);
  });

  it('目录为空时只给默认项与存量项', () => {
    const options = buildRouteOptions([], '', '', '会话当前的模型（默认）');
    expect(options).toEqual([{ value: '', label: '会话当前的模型（默认）' }]);
  });

  it('目录重复项按 value 去重', () => {
    const duplicated = [
      { id: 'p', models: [{ id: 'm', name: null }] },
      { id: 'p', models: [{ id: 'm', name: null }] },
    ];
    const options = buildRouteOptions(duplicated, '', '', '会话当前的模型');
    expect(options).toHaveLength(2);
  });

  it('往返幂等：routeValueOf∘splitRouteValue 对各形态 value 恒等', () => {
    const values = [
      '',
      'magpie/group/general',
      'deepseek/deepseek-chat',
      '/model',
      'openai/',
      'p/m',
    ];
    for (const value of values) {
      const { provider, model } = splitRouteValue(value);
      expect(routeValueOf(provider, model)).toBe(value);
    }
  });

  it('分组显示名：groupLabel 取 group.name，缺省回退 group.id', () => {
    const named = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        models: [{ id: 'claude-sonnet-4', name: 'Claude Sonnet 4' }],
      },
      {
        id: 'deepseek',
        models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      },
    ];
    const options = buildRouteOptions(named, '', '', '会话当前的模型（默认）');
    expect(options[1]?.group).toBe('anthropic');
    expect(options[1]?.groupLabel).toBe('Anthropic');
    expect(options[2]?.group).toBe('deepseek');
    expect(options[2]?.groupLabel).toBe('deepseek');
  });
});
