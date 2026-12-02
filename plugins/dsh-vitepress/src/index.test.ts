/**
 * 插件行契约测试：loader 三符号、装载日志、工具注册面与工具数登记。
 *
 * 工具数口径由 src/index.ts 的 TOOL_COUNT 常量统一（三处登记之一）：
 * 卡1 = 0，卡2 = 3，卡3 = 4，卡4 = 6，补A = 7，扩3 = 9（终态）。
 */
import { readFileSync } from 'node:fs';

import type { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { apply, inject, name, TOOL_COUNT } from './index.ts';
import { PROJECT_TOOL_NAMES } from './tools/project-tools.ts';

/** 被注册工具的最小结构面（本卡只断言 name）。 */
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
    get: () => undefined,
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

  it('注册的工具数与 TOOL_COUNT 一致（卡2 为 3）', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, tools } = stubCtx();

    apply(ctx);

    expect(TOOL_COUNT).toBe(3);
    expect(tools).toHaveLength(TOOL_COUNT);
  });

  it('注册的工具名唯一、带 vitepress_ 前缀且与常量表一致', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, tools } = stubCtx();

    apply(ctx);

    const names = tools.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const toolName of names) {
      expect(toolName.startsWith('vitepress_')).toBe(true);
    }
    expect(names).toEqual([...PROJECT_TOOL_NAMES]);
  });

  it('装载后清理函数可安全调用且可重复调用', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, disposers } = stubCtx();

    apply(ctx);

    expect(disposers.length).toBeGreaterThan(0);
    for (const disposer of disposers) {
      expect(() => disposer()).not.toThrow();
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

    expect(patch).not.toMatch(/^\s+inject:/m);
  });

  it('package.json 是 TS 源码入口的私有包', () => {
    const pkg = readPackageJson();

    expect(pkg.name).toBe('@zhidal/dsh-vitepress');
    expect(pkg.type).toBe('module');
    expect(pkg.main).toBe('src/index.ts');
    expect(pkg.private).toBe(true);
    // 工具数登记面（docs/bundle-architecture.md）必须随包发布。
    expect(pkg.files).toContain('docs');
  });

  it('工具数在 README 与 bundle 架构文档里登记为 3', () => {
    const readme = readFileSync(
      new URL('../README.md', import.meta.url),
      'utf8',
    );
    const architecture = readFileSync(
      new URL('../docs/bundle-architecture.md', import.meta.url),
      'utf8',
    );

    expect(readme).toContain('**工具数 = 3**');
    expect(readme).toContain('| 卡 2 store + 项目工具');
    expect(architecture).toContain('## 工具数登记（当前 = 3）');
    expect(architecture).toContain('**卡 2 = 3**');
  });

  it('依赖策略：框架包只进 devDependencies 且不进运行时依赖', () => {
    const pkg = readPackageJson();
    const devDependencies = (pkg.devDependencies ?? {}) as Record<
      string,
      string
    >;

    // 框架包（cordis / dsh-tools / dsh-atomic-write / dsh-home-paths /
    // dsh-workspace）由宿主提供，只作类型与开发期依赖。
    expect(Object.keys(devDependencies).sort()).toEqual([
      '@deepseek-ai/cordis',
      '@deepseek-ai/dsh-atomic-write',
      '@deepseek-ai/dsh-home-paths',
      '@deepseek-ai/dsh-tools',
      '@deepseek-ai/dsh-workspace',
    ]);
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.peerDependencies).toBeUndefined();
  });
});
