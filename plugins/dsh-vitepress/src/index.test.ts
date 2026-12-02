/**
 * 插件行契约测试：loader 三符号、装载日志、工具注册面与工具数登记。
 *
 * 工具数口径由 src/index.ts 的 TOOL_COUNT 常量统一（三处登记之一）：
 * 卡1 = 0，卡2 = 3，卡3 = 4，卡4 = 6，补A = 7，扩3 = 9（终态）。
 *
 * 注意：卡1 的 devDependencies 只含 @deepseek-ai/cordis（清单 [1] 口径），
 * 故这里用结构化最小类型描述「被注册的工具」，不 import dsh-tools 类型——
 * 卡2 起工具面真正落地时再引入 @deepseek-ai/dsh-tools 的 ToolDefinition。
 */
import { readFileSync } from 'node:fs';

import type { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { apply, inject, name, TOOL_COUNT } from './index.ts';

/** 被注册工具的最小结构面（卡1 只需要 name）。 */
interface RegisteredTool {
  name: string;
}

interface StubCtx {
  ctx: Context;
  tools: RegisteredTool[];
  disposers: Array<() => void>;
}

/** 最小 cordis 上下文假体：effect 立即执行，清理函数收集。 */
function stubCtx(): StubCtx {
  const tools: RegisteredTool[] = [];
  const disposers: Array<() => void> = [];
  const ctx = {
    effect: (fn: () => (() => void) | void) => {
      const disposer = fn();
      if (typeof disposer === 'function') disposers.push(disposer);
    },
    tools: {
      register: (tool: RegisteredTool) => {
        tools.push(tool);
        return () => {};
      },
    },
  } as unknown as Context;
  return { ctx, tools, disposers };
}

/** 读包清单（契约断言用）。 */
function readPackageJson(): Record<string, unknown> {
  return JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('dsh-vitepress', () => {
  it('导出 loader 依赖的三个契约符号', () => {
    expect(name).toBe('dsh-vitepress');
    expect(typeof apply).toBe('function');
    expect(inject).toContain('tools');
  });

  it('装载时打印插件名前缀日志', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx } = stubCtx();

    apply(ctx);

    expect(
      log.mock.calls.some((call) =>
        String(call[0]).startsWith('[dsh-vitepress]'),
      ),
    ).toBe(true);
  });

  it('注册的工具数与 TOOL_COUNT 一致（卡1 为 0）', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, tools } = stubCtx();

    apply(ctx);

    expect(TOOL_COUNT).toBe(0);
    expect(tools).toHaveLength(TOOL_COUNT);
  });

  it('注册的工具名唯一且带 vitepress_ 前缀', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, tools } = stubCtx();

    apply(ctx);

    // 卡1 工具数为 0：显式表达「当前没有工具」，避免空数组遍历变成空断言。
    if (TOOL_COUNT === 0) {
      expect(tools).toEqual([]);
      return;
    }
    const names = tools.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const toolName of names) {
      expect(toolName.startsWith('vitepress_')).toBe(true);
    }
  });

  it('装载后清理函数可安全调用（卡1 无资源）', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, disposers } = stubCtx();

    apply(ctx);

    for (const disposer of disposers) {
      expect(() => disposer()).not.toThrow();
    }
  });

  it('bundle 接线就位：cordis.patch.yml 有 insert 行且 id 与 name 一致', () => {
    const patch = readFileSync(
      new URL('../cordis.patch.yml', import.meta.url),
      'utf8',
    );

    expect(patch).toContain('- insert:');
    expect(patch).toContain(`id: ${name}`);
    expect(patch).toContain(`name: './src/index.ts'`);
  });

  it('插件行不声明硬依赖 inject（避免非 web profile 下停摆）', () => {
    const patch = readFileSync(
      new URL('../cordis.patch.yml', import.meta.url),
      'utf8',
    );

    // 卡1 无 web 面：行级 inject 会把插件在无 webServer 的 profile 下钉死。
    expect(patch).not.toMatch(/^\s+inject:/m);
  });

  it('package.json 是 TS 源码入口的私有包', () => {
    const pkg = readPackageJson();

    expect(pkg.name).toBe('@zhidal/dsh-vitepress');
    expect(pkg.type).toBe('module');
    expect(pkg.main).toBe('src/index.ts');
    expect(pkg.private).toBe(true);
  });

  it('依赖策略：框架包只进 devDependencies 且不进运行时依赖', () => {
    const pkg = readPackageJson();
    const devDependencies = (pkg.devDependencies ?? {}) as Record<
      string,
      string
    >;

    // 卡1 清单要求 devDeps 仅 cordis；运行时依赖必须为空（框架由宿主提供）。
    expect(Object.keys(devDependencies)).toEqual(['@deepseek-ai/cordis']);
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.peerDependencies).toBeUndefined();
  });
});
