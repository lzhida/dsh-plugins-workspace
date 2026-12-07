/**
 * 契约测试：vendored 产物的可加载性与依赖纪律。
 *
 * 这些断言对应 scripts/build.ts 的构建断言，但跑在 vitest 里（仓库根零配置
 * vitest，默认发现 src 目录下的 test 文件），保证 CI 的 `pnpm test` 也能守住。
 *
 * 本包已与上游 cloader/dsh-taskboard 脱钩（2026-12-01）：曾经的「与上游逐字
 * 一致」内容级约束随上游同步义务一并退役——上游仓库仅作参考读物，本包独立
 * 演进。历史台账冻结在 docs/upstream-sha256.txt / docs/local-sha256.txt /
 * docs/local-patches.json（供未来参考上游 diff 时重建基线），不再被本测试引用。
 *
 * 前提：产物已构建（仓库 install 会触发本包 prepare → build；本地可用
 * `pnpm --filter @zhidal/dsh-kanban build` 补齐）。
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

/** 包根目录（src/local/ → ../../）。 */
const pkgRoot = new URL('../../', import.meta.url);

/** 产物路径。 */
const distIndex = fileURLToPath(new URL('dist/index.js', pkgRoot));
const distInvariant = fileURLToPath(new URL('dist/invariant.js', pkgRoot));
const distClient = fileURLToPath(new URL('dist/client/index.js', pkgRoot));

/** 包清单。 */
const pkg = JSON.parse(
  readFileSync(fileURLToPath(new URL('package.json', pkgRoot)), 'utf8'),
) as {
  name: string;
  main: string;
  exports: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  engines?: { node?: string; dsh?: string };
  dsh: { client?: { platform?: string; inject?: string[] } };
};

describe('dsh-kanban（vendored）包契约', () => {
  it('产物齐备：宿主半区、invariant、浏览器半区', () => {
    expect(existsSync(distIndex)).toBe(true);
    expect(existsSync(distInvariant)).toBe(true);
    expect(existsSync(distClient)).toBe(true);
  });

  it('包清单的入口指向真实产物', () => {
    expect(pkg.main).toBe('dist/index.js');
    expect(existsSync(fileURLToPath(new URL(pkg.main, pkgRoot)))).toBe(true);
    for (const target of Object.values(pkg.exports)) {
      if (target === './package.json') continue;
      expect(existsSync(fileURLToPath(new URL(target, pkgRoot)))).toBe(true);
    }
  });

  it('浏览器半区声明存在且声明 slots 注入', () => {
    expect(pkg.dsh.client?.platform).toBe('web');
    expect(pkg.dsh.client?.inject).toContain('slots');
  });

  it('宿主半区导出插件契约：name / inject / apply', async () => {
    const mod = (await import(distIndex)) as {
      name?: string;
      inject?: string[];
      apply?: unknown;
    };
    expect(mod.name).toBe('dsh-kanban');
    expect(mod.inject).toEqual(['tools', 'systemPrompt']);
    expect(typeof mod.apply).toBe('function');
  });

  it('invariant 伴生插件导出正确的插件名', async () => {
    const mod = (await import(distInvariant)) as { name?: string };
    expect(mod.name).toBe('dsh-kanban-invariant');
  });

  it('宿主半区零运行时 @deepseek-ai 引用（值导入会顶替宿主包）', () => {
    const source = readFileSync(distIndex, 'utf8');
    expect(source).not.toMatch(/from\s*["']@deepseek-ai\//);
    expect(source).not.toMatch(/require\(["']@deepseek-ai\//);
  });

  it('invariant 产物同样零运行时 @deepseek-ai 引用', () => {
    const source = readFileSync(distInvariant, 'utf8');
    expect(source).not.toMatch(/from\s*["']@deepseek-ai\//);
    expect(source).not.toMatch(/require\(["']@deepseek-ai\//);
  });

  it('运行时依赖不含 @deepseek-ai/*（会顶替宿主包并导致实例启动失败）', () => {
    const runtime = pkg.dependencies ?? {};
    for (const name of Object.keys(runtime)) {
      expect(name, `dependencies 不得包含 ${name}`).not.toMatch(
        /^@deepseek-ai\//,
      );
    }
    // 构建工具必须在 dependencies：git 安装会触发 prepare → build，
    // 而 pnpm 对 git 依赖不保证安装 devDependencies。
    expect(Object.keys(runtime)).toContain('esbuild');
    expect(pkg.devDependencies?.esbuild).toBeUndefined();
  });

  it('浏览器半区保持 react external 且不打包第二份 react-dom', () => {
    const source = readFileSync(distClient, 'utf8');
    expect(source).toContain('require("react")');
    expect(source).not.toContain('react-dom.production');
  });

  it('React 运行时与类型停在 19 线（宿主 alpha.2 起不再支持 React 18）', () => {
    const dev = pkg.devDependencies ?? {};
    const major = (range: string | undefined): string | undefined =>
      range?.match(/(\d+)/)?.[1];
    expect(major(dev.react), 'react 必须停在 19 线').toBe('19');
    expect(major(dev['react-dom']), 'react-dom 必须停在 19 线').toBe('19');
    expect(major(dev['@types/react']), '@types/react 必须停在 19 线').toBe(
      '19',
    );
    expect(
      major(dev['@types/react-dom']),
      '@types/react-dom 必须停在 19 线',
    ).toBe('19');
    expect(
      major(dev['@testing-library/react']),
      '@testing-library/react 必须停在 16 线（v16 起支持 React 19）',
    ).toBe('16');
  });

  it('浏览器半区把 react-dom/client 交回宿主（React 19 客户端入口不得内联）', () => {
    const source = readFileSync(distClient, 'utf8');
    // 产物里若出现 react-dom/client，只能以外部 require 形式出现（不得内联第二份 react-dom）
    for (const hit of source.matchAll(/react-dom\/client/g)) {
      const at = hit.index ?? 0;
      const around = source.slice(Math.max(0, at - 40), at + 40);
      expect(around).toContain('require("react-dom/client")');
    }
    // 构建脚本的浏览器半区 external 清单必须显式列出 react-dom/client
    const script = readFileSync(
      fileURLToPath(new URL('scripts/build.ts', pkgRoot)),
      'utf8',
    );
    expect(script).toContain("'react-dom/client'");
  });

  it('浏览器半区带 __ModuleLoader__ 注册壳且 id 与包名一致', () => {
    const source = readFileSync(distClient, 'utf8');
    expect(source).toContain('__ModuleLoader__.load');
    expect(source).toContain(pkg.name);
  });

  it('浏览器半区可在宿主沙箱中执行并交出正确的模块导出', () => {
    const source = readFileSync(distClient, 'utf8');
    const reactStub = {
      createElement: () => ({}),
      useState: () => [undefined, () => undefined],
      useRef: () => ({ current: null }),
      useEffect: () => undefined,
      useMemo: () => undefined,
      useCallback: () => () => undefined,
      useSyncExternalStore: () => undefined,
    };
    const jsxStub = {
      jsx: () => ({}),
      jsxs: () => ({}),
      Fragment: Symbol('Fragment'),
    };
    let registration:
      | {
          id?: string;
          factory?: (require: (id: string) => unknown) => unknown;
        }
      | undefined;

    const sandbox: Record<string, unknown> = {
      console,
      setTimeout,
      clearTimeout,
      __ModuleLoader__: {
        load: (reg: typeof registration) => {
          registration = reg;
        },
      },
    };

    runInNewContext(source, sandbox);

    expect(registration, '产物未向 __ModuleLoader__ 注册').toBeDefined();
    expect(registration?.id).toBe(pkg.name);
    expect(typeof registration?.factory).toBe('function');

    const mod = registration?.factory?.((id: string) => {
      if (id === 'react') return reactStub;
      if (id === 'react/jsx-runtime') return jsxStub;
      if (id === 'react-dom') return { createPortal: () => ({}) };
      throw new Error(`产物请求了未预期的模块: ${id}`);
    }) as { name?: string; inject?: string[]; apply?: unknown };

    expect(mod.name).toBe('dsh-kanban/client');
    expect(typeof mod.apply).toBe('function');
  });

  it('cordis.patch.yml 的插件名与包名一致（loader 按 name 找模块、按 id 去重）', () => {
    const patch = readFileSync(
      fileURLToPath(new URL('cordis.patch.yml', pkgRoot)),
      'utf8',
    );
    expect(patch).toContain(`name: '${pkg.name}'`);
    expect(patch).toContain('id: dsh-kanban');
  });
});
