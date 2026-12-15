import { afterEach, describe, expect, it, vi } from 'vitest';

import { apply, inject, name } from './index.ts';
import { SKILL_CONTENT, SKILL_NAME } from './skill/skill-content.ts';
import { KANBAN_TOOL_NAMES } from './tools/register.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('dsh-kanban-mode 插件入口', () => {
  it('inject 数组含 agentPresets、skills 与 tools', () => {
    expect(inject).toContain('agentPresets');
    expect(inject).toContain('skills');
    expect(inject).toContain('tools');
  });

  it('装载日志符合 [name] 前缀约定', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await apply({
      agentPresets: { register: vi.fn().mockResolvedValue(undefined) },
      skills: { register: vi.fn().mockResolvedValue(undefined) },
      tools: { register: vi.fn(() => () => {}) },
    });
    expect(
      log.mock.calls.some((call) => String(call[0]).startsWith(`[${name}] `)),
    ).toBe(true);
  });

  it('注册 id 为 kanban-mode 的预设', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const register = vi.fn().mockResolvedValue(undefined);
    await apply({
      agentPresets: { register },
      skills: { register: vi.fn().mockResolvedValue(undefined) },
      tools: { register: vi.fn(() => () => {}) },
    });
    expect(register).toHaveBeenCalledTimes(1);
    const definition = register.mock.calls[0]![0] as {
      id: string;
      name: string;
      plugins: { id?: string; name: string }[];
    };
    expect(definition.id).toBe('kanban-mode');
    expect(definition.name).toBe('看板模式');
    // 官方 standard 复刻 24 行（DSH 0.3.0-rc.2）+ 末尾看板上下文行。
    expect(definition.plugins).toHaveLength(25);
  });

  it('apply 同时注册预设、内嵌 skill 与四个工具', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const registerPreset = vi.fn().mockResolvedValue(undefined);
    const registerSkill = vi.fn().mockResolvedValue(undefined);
    const registerTool = vi.fn<(tool: { name: string }) => () => void>(
      () => () => {},
    );
    await apply({
      agentPresets: { register: registerPreset },
      skills: { register: registerSkill },
      tools: { register: registerTool },
    });
    expect(registerSkill).toHaveBeenCalledTimes(1);
    const spec = registerSkill.mock.calls[0]![0] as Record<string, unknown>;
    expect(spec['name']).toBe(SKILL_NAME);
    expect(spec['source']).toBe('bundled');
    expect(spec['content']).toBe(SKILL_CONTENT);
    // skill 注册发生在预设注册之后。
    expect(registerSkill.mock.invocationCallOrder[0]).toBeGreaterThan(
      registerPreset.mock.invocationCallOrder[0]!,
    );
    // 四个工具全部注册，注册名与 KANBAN_TOOL_NAMES 一致，且发生在 skill 之后。
    expect(registerTool).toHaveBeenCalledTimes(4);
    const toolNames = registerTool.mock.calls.map(
      (call) => (call[0] as { name: string }).name,
    );
    expect(toolNames).toEqual([...KANBAN_TOOL_NAMES]);
    expect(registerTool.mock.invocationCallOrder[0]).toBeGreaterThan(
      registerSkill.mock.invocationCallOrder[0]!,
    );
  });

  it('四个工具全部注册成功时打固定成功日志', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await apply({
      agentPresets: { register: vi.fn().mockResolvedValue(undefined) },
      skills: { register: vi.fn().mockResolvedValue(undefined) },
      tools: { register: vi.fn(() => () => {}) },
    });
    expect(
      log.mock.calls.some((call) =>
        String(call[0]).includes('registered 4 kanban tools'),
      ),
    ).toBe(true);
  });

  it('插件卸载的清理函数会注销已注册的看板模式工具', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const disposed: string[] = [];
    const cleanups: Array<() => void> = [];
    await apply({
      agentPresets: { register: vi.fn().mockResolvedValue(undefined) },
      skills: { register: vi.fn().mockResolvedValue(undefined) },
      tools: {
        register: vi.fn((tool: { name: string }) => () => {
          disposed.push(tool.name);
        }),
      },
      effect: (fn: () => (() => void) | void) => {
        const cleanup = fn();
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      },
    });
    // 注册期只注册不注销。
    expect(disposed).toEqual([]);
    // 卸载期（cordis 调用 effect 注册的清理函数）逐个注销已注册工具。
    for (const cleanup of cleanups) cleanup();
    expect(disposed.sort()).toEqual([...KANBAN_TOOL_NAMES].sort());
  });

  it('插件卸载时注销宿主回交的预设与 skill（宿主 rc.2 起 register 返回注销函数）', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const released: string[] = [];
    const cleanups: Array<() => void> = [];
    await apply({
      agentPresets: {
        register: vi.fn().mockResolvedValue(() => {
          released.push('preset');
        }),
      },
      skills: {
        register: vi.fn().mockResolvedValue(() => {
          released.push('skill');
        }),
      },
      tools: { register: vi.fn(() => () => {}) },
      effect: (fn: () => (() => void) | void) => {
        const cleanup = fn();
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      },
    });
    // 注册期只注册不注销。
    expect(released).toEqual([]);
    // 卸载期逐个释放宿主回交的注销函数（否则热重载后同 id 再注册会撞 Duplicate）。
    for (const cleanup of cleanups) cleanup();
    expect(released.sort()).toEqual(['preset', 'skill']);
  });

  it('宿主未回交注销函数时卸载不报错（旧宿主形状）', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cleanups: Array<() => void> = [];
    await apply({
      agentPresets: { register: vi.fn().mockResolvedValue(undefined) },
      skills: { register: vi.fn().mockResolvedValue(undefined) },
      tools: { register: vi.fn(() => () => {}) },
      effect: (fn: () => (() => void) | void) => {
        const cleanup = fn();
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      },
    });
    expect(() => {
      for (const cleanup of cleanups) cleanup();
    }).not.toThrow();
  });

  it('agentPresets 服务缺失时预设跳过但 skill 与工具照常注册', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const registerSkill = vi.fn().mockResolvedValue(undefined);
    const registerTool = vi.fn<(tool: { name: string }) => () => void>(
      () => () => {},
    );
    await expect(
      apply({
        skills: { register: registerSkill },
        tools: { register: registerTool },
      }),
    ).resolves.toBeUndefined();
    expect(String(warn.mock.calls[0]![0])).toContain('agentPresets');
    expect(registerSkill).toHaveBeenCalledTimes(1);
    expect(registerTool).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('skills 服务缺失时预设与工具照常注册、skill 只告警', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const registerPreset = vi.fn().mockResolvedValue(undefined);
    const registerTool = vi.fn<(tool: { name: string }) => () => void>(
      () => () => {},
    );
    await expect(
      apply({
        agentPresets: { register: registerPreset },
        tools: { register: registerTool },
      }),
    ).resolves.toBeUndefined();
    expect(registerPreset).toHaveBeenCalledTimes(1);
    expect(registerTool).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('skills');
  });

  it('tools 服务缺失时三工具降级、预设与 skill 照常注册', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const registerPreset = vi.fn().mockResolvedValue(undefined);
    const registerSkill = vi.fn().mockResolvedValue(undefined);
    await expect(
      apply({
        agentPresets: { register: registerPreset },
        skills: { register: registerSkill },
      }),
    ).resolves.toBeUndefined();
    expect(registerPreset).toHaveBeenCalledTimes(1);
    expect(registerSkill).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('tools');
  });

  it('三个服务都缺失时只告警不抛错', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(apply({})).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(3);
    expect(String(warn.mock.calls[0]![0])).toContain('agentPresets');
    expect(String(warn.mock.calls[1]![0])).toContain('skills');
    expect(String(warn.mock.calls[2]![0])).toContain('tools');
  });

  it('预设注册失败时只告警且 skill 与工具照常注册', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const registerPreset = vi
      .fn()
      .mockRejectedValue(new Error('Duplicate agent preset: kanban-mode'));
    const registerSkill = vi.fn().mockResolvedValue(undefined);
    const registerTool = vi.fn<(tool: { name: string }) => () => void>(
      () => () => {},
    );
    await expect(
      apply({
        agentPresets: { register: registerPreset },
        skills: { register: registerSkill },
        tools: { register: registerTool },
      }),
    ).resolves.toBeUndefined();
    expect(
      warn.mock.calls.some((call) =>
        String(call[0]).includes('Duplicate agent preset'),
      ),
    ).toBe(true);
    expect(registerSkill).toHaveBeenCalledTimes(1);
    expect(registerTool).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
