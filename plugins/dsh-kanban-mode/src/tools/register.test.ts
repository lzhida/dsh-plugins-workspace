import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  KANBAN_TOOL_NAMES,
  registerKanbanTools,
  type KanbanToolsContext,
} from './register.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * 造一个仿宿主 tools 注册表：同名重复注册抛错，disposer 负责摘除。
 * 用来验证「注册 → 注销 → 可再次注册」的完整生命周期。
 */
function createRegistry(): {
  register: (tool: { name: string }) => () => void;
  names: () => string[];
} {
  const registry = new Map<string, { name: string }>();
  return {
    register(tool) {
      if (registry.has(tool.name)) {
        throw new Error(`duplicate tool: ${tool.name}`);
      }
      registry.set(tool.name, tool);
      return () => {
        registry.delete(tool.name);
      };
    },
    names: () => [...registry.keys()],
  };
}

describe('dsh-kanban-mode tools：注册入口', () => {
  it('KANBAN_TOOL_NAMES 与四个工具一一对应', () => {
    expect([...KANBAN_TOOL_NAMES]).toEqual([
      'kanban_ready_cards',
      'kanban_plan_check',
      'kanban_schedule_run',
      'kanban_harvest',
    ]);
  });

  it('tools 服务缺失时 warn 后跳过全部工具注册', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const dispose = registerKanbanTools({});
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('tools 服务不可用');
    expect(
      log.mock.calls.some((call) => String(call[0]).includes('registered')),
    ).toBe(false);
    // 降级路径也必须返回可调用的空清理函数（卸载期不会炸）。
    expect(typeof dispose).toBe('function');
    expect(() => dispose()).not.toThrow();
  });

  it('四个工具逐个注册到宿主 tools 注册表并打固定成功日志', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const register = vi.fn<(tool: { name: string }) => () => void>(
      () => () => {},
    );
    registerKanbanTools({ tools: { register } });
    expect(register).toHaveBeenCalledTimes(4);
    const names = register.mock.calls.map(
      (call) => (call[0] as { name: string }).name,
    );
    expect(names).toEqual([...KANBAN_TOOL_NAMES]);
    expect(
      log.mock.calls.some((call) =>
        String(call[0]).includes('[dsh-kanban-mode] registered 4 kanban tools'),
      ),
    ).toBe(true);
  });

  it('每个工具定义形状对齐 vendored sdk 契约（name/description/parameters/output/execute）', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const register = vi.fn<(tool: { name: string }) => () => void>(
      () => () => {},
    );
    registerKanbanTools({ tools: { register } });
    for (const call of register.mock.calls) {
      const tool = call[0] as {
        name: string;
        description: string;
        parameters: unknown;
        output: { schema: unknown; render: unknown };
        execute: unknown;
      };
      expect(typeof tool.name).toBe('string');
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.parameters).toMatchObject({ type: 'object' });
      expect(tool.output).toHaveProperty('schema');
      expect(typeof tool.output.render).toBe('function');
      expect(typeof tool.execute).toBe('function');
    }
  });

  it('单个工具注册失败只 warn 该工具，其余照常注册', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const register = vi.fn((tool: { name: string }) => {
      if (tool.name === 'kanban_plan_check') {
        throw new Error('duplicate tool');
      }
      return () => {};
    });
    registerKanbanTools({ tools: { register } });
    expect(
      warn.mock.calls.some((call) =>
        String(call[0]).includes('kanban_plan_check'),
      ),
    ).toBe(true);
    expect(String(warn.mock.calls[0]![0])).toContain('duplicate tool');
    expect(
      log.mock.calls.some((call) =>
        String(call[0]).includes('[dsh-kanban-mode] registered 3 kanban tools'),
      ),
    ).toBe(true);
  });

  it('注册上下文的 ctx.get 面随工具闭包传递（execute 可软读取板服务）', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const register = vi.fn<(tool: { name: string }) => () => void>(
      () => () => {},
    );
    const ctx: KanbanToolsContext = {
      tools: { register },
      get: () => undefined,
    };
    registerKanbanTools(ctx);
    const readyCards = register.mock.calls[0]![0] as unknown as {
      execute: (args: unknown, exec: unknown) => Promise<unknown>;
    };
    // ctx.get 返回 undefined → 板服务缺失的可操作错误（证明软读取面已传入）。
    await expect(readyCards.execute({}, undefined)).rejects.toThrowError(
      'dsh-kanban 服务不可用',
    );
  });

  it('清理函数注销全部已注册工具，注销后可重新注册同名工具', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const registry = createRegistry();
    const dispose = registerKanbanTools({
      tools: { register: registry.register },
    });
    expect(registry.names()).toEqual([...KANBAN_TOOL_NAMES]);
    dispose();
    expect(registry.names()).toEqual([]);
    // 注销后同名工具可再次注册（宿主不会再抛重名错误）。
    expect(() =>
      registerKanbanTools({ tools: { register: registry.register } }),
    ).not.toThrow();
  });

  it('单个工具注册失败时其余工具仍会被清理函数注销', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const disposed: string[] = [];
    const register = vi.fn((tool: { name: string }) => {
      if (tool.name === 'kanban_plan_check') {
        throw new Error('duplicate tool');
      }
      return () => {
        disposed.push(tool.name);
      };
    });
    const dispose = registerKanbanTools({ tools: { register } });
    dispose();
    expect(disposed).toEqual([
      'kanban_ready_cards',
      'kanban_schedule_run',
      'kanban_harvest',
    ]);
  });

  it('某个工具注销抛错时其余工具照常注销', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const disposed: string[] = [];
    const register = vi.fn((tool: { name: string }) => {
      if (tool.name === 'kanban_ready_cards') {
        return () => {
          throw new Error('dispose failed');
        };
      }
      return () => {
        disposed.push(tool.name);
      };
    });
    const dispose = registerKanbanTools({ tools: { register } });
    expect(() => dispose()).not.toThrow();
    expect(disposed).toEqual([
      'kanban_plan_check',
      'kanban_schedule_run',
      'kanban_harvest',
    ]);
    expect(
      warn.mock.calls.some((call) =>
        String(call[0]).includes('注销看板模式工具失败'),
      ),
    ).toBe(true);
  });

  it('宿主 register 返回非函数时跳过该 disposer，不让卸载期清理流程炸掉', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const register = vi.fn<(tool: { name: string }) => () => void>(
      () => undefined as unknown as () => void,
    );
    const dispose = registerKanbanTools({ tools: { register } });
    expect(() => dispose()).not.toThrow();
  });
});
