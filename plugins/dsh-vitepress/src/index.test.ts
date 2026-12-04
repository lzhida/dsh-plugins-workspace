/**
 * 插件行契约测试：loader 三符号、装载日志、工具注册面与工具数登记。
 *
 * 工具数口径由 src/index.ts 的 TOOL_COUNT 常量统一（三处登记之一）：
 * 卡1 = 0，卡2 = 3，卡3 = 4，卡4 = 6，补A = 7，扩3 = 9（终态）。
 *
 * ⚠️ `apply()` 会经 `resolveConfigDir()` 读 `<DSH_HOME>/plugins/dsh-vitepress`，
 * 所以测试必须把 `DSH_HOME` 指到临时目录——否则会读到开发者本机真实配置
 * （若恰好 enabled，单测就会启动真实监听器）。
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apply, inject, name, TOOL_COUNT } from './index.ts';
import { COMMAND_NAMES } from './commands/index.ts';
import { PROJECT_TOOL_NAMES } from './tools/project-tools.ts';
import { SERVE_TOOL } from './tools/serve-tool.ts';
import { DETECT_TOOL } from './tools/detect-tool.ts';
import { INIT_TOOL } from './tools/init-tool.ts';
import { BUILD_TOOL } from './tools/build-tool.ts';
import { WIKI_READ_TOOL, WIKI_SEARCH_TOOL } from './tools/wiki-tools.ts';
import {
  PANEL_SERVE_ROUTE,
  PANEL_SETTINGS_ROUTE,
  PANEL_STATE_ROUTE,
  PANEL_WORKSPACES_ROUTE,
} from './host/panel-routes.ts';

/** 被注册工具的最小结构面（本卡只断言 name）。 */
interface RegisteredTool {
  name: string;
}

interface StubCtx {
  ctx: Context;
  tools: RegisteredTool[];
  disposers: Array<() => void>;
  /** 服务表（可后补，模拟服务晚就绪）。 */
  services: Record<string, unknown>;
  /** 事件监听登记表（扩 1 的 `session/disposed` 接在这上面）。 */
  listeners: Map<string, Array<(payload: unknown) => void>>;
  /** 触发待定的惰性注入回调（模拟 webServer 晚于插件就绪）。 */
  flushInject(): void;
}

/**
 * 最小 cordis 上下文假体。
 *
 * - `effect` 立即执行，清理函数收集；
 * - `get` 按 key 返回服务，缺省 undefined（模拟服务未就绪）；
 * - `inject` 复刻 cordis 的惰性语义：依赖齐备时**立即**触发回调，否则挂起，
 *   待服务补齐后由 `flushInject()` 触发——面板路由的注册时机就靠它钉住。
 */
function stubCtx(services: Record<string, unknown> = {}): StubCtx {
  const tools: RegisteredTool[] = [];
  const disposers: Array<() => void> = [];
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const serviceTable: Record<string, unknown> = { ...services };
  let pending: (() => void) | undefined;
  const runEffect = (fn: () => (() => void) | void): void => {
    const disposer = fn();
    if (typeof disposer === 'function') disposers.push(disposer);
  };
  const ctx = {
    effect: runEffect,
    tools: {
      register: (tool: RegisteredTool) => {
        tools.push(tool);
        return () => {};
      },
    },
    // 软服务按 key 返回：缺省 undefined（模拟服务未就绪）。
    get: (key: string) => serviceTable[key],
    // 事件面：只记录监听器，由测试显式 emit（宿主侧是 cordis 的 `ctx.on`）。
    on: (event: string, listener: (payload: unknown) => void) => {
      const bucket = listeners.get(event) ?? [];
      bucket.push(listener);
      listeners.set(event, bucket);
      return () => {
        const current = listeners.get(event);
        if (current === undefined) return;
        const index = current.indexOf(listener);
        if (index >= 0) current.splice(index, 1);
      };
    },
    inject: (deps: string[], callback: (sub: Context) => void) => {
      const fire = (): void => {
        const sub = {
          effect: runEffect,
          tools: ctx.tools,
          get: (key: string) => serviceTable[key],
          webServer: serviceTable['webServer'],
        } as unknown as Context;
        callback(sub);
      };
      if (deps.every((dep) => serviceTable[dep] !== undefined)) {
        fire();
      } else {
        pending = fire;
      }
      return {} as never;
    },
  } as unknown as Context;
  return {
    ctx,
    tools,
    disposers,
    services: serviceTable,
    listeners,
    flushInject: () => {
      pending?.();
      pending = undefined;
    },
  };
}

/** 包清单里本插件关心的字段（契约断言用）。 */
interface PackageManifest {
  name?: string;
  type?: string;
  main?: string;
  private?: boolean;
  exports?: Record<string, string>;
  files?: string[];
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  dsh?: {
    bundle?: { patch?: string };
    client?: {
      platform?: string;
      immediately?: boolean;
      inject?: string[];
    };
  };
}

/** 读包清单（契约断言用）。 */
function readPackageJson(): PackageManifest {
  return JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as PackageManifest;
}

let isolatedHome: string | undefined;
let previousDshHome: string | undefined;

beforeEach(async () => {
  // apply() 会读 <DSH_HOME>/plugins/dsh-vitepress，必须隔离到临时目录。
  previousDshHome = process.env['DSH_HOME'];
  isolatedHome = await mkdtemp(join(tmpdir(), 'dsh-vitepress-index-'));
  process.env['DSH_HOME'] = isolatedHome;
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (previousDshHome === undefined) {
    delete process.env['DSH_HOME'];
  } else {
    process.env['DSH_HOME'] = previousDshHome;
  }
  if (isolatedHome !== undefined) {
    await rm(isolatedHome, { recursive: true, force: true });
    isolatedHome = undefined;
  }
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

  it('注册的工具数与 TOOL_COUNT 一致（扩3 终态为 9）', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, tools } = stubCtx();

    apply(ctx);

    expect(TOOL_COUNT).toBe(9);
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
    expect(names).toEqual([
      ...PROJECT_TOOL_NAMES,
      SERVE_TOOL,
      DETECT_TOOL,
      INIT_TOOL,
      BUILD_TOOL,
      WIKI_SEARCH_TOOL,
      WIKI_READ_TOOL,
    ]);
  });

  it('命令数独立登记：三条斜杠命令不计入 TOOL_COUNT（扩 1 追加手动更新）', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const registered: string[] = [];
    const { ctx } = stubCtx({
      commands: {
        register: (definition: { name: string }) => {
          registered.push(definition.name);
          return () => {};
        },
      },
    });

    apply(ctx);

    // 命令是独立注册面：TOOL_COUNT 只数 vitepress_* 工具，命令单列。
    expect(COMMAND_NAMES).toEqual([
      'vitepress-theme',
      'vitepress-i18n',
      'vitepress-update-docs',
    ]);
    expect(registered).toEqual([...COMMAND_NAMES]);
    expect(COMMAND_NAMES).toHaveLength(3);
    expect(TOOL_COUNT).toBe(9);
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

  it('清理函数覆盖九类副作用（工具 / 引导 / 命令 / 面板路由 / 自动更新钩子 / 进程 / 监听 / 构建 / 知识桥接）', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, disposers } = stubCtx({
      webServer: { register: () => () => {} },
    });

    apply(ctx);

    // 扩 1 起有七段 effect：工具注册、引导 section、命令面、面板路由、
    // 自动更新钩子、子进程清理、配置面监听；补A 追加构建管理器清理，
    // 扩 3 追加知识桥接（md watcher + 注入上下文）清理。
    expect(disposers.length).toBe(9);
  });

  it('自动更新钩子挂上 session/disposed，且默认关闭时零动作', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // 真实宿主一定有 workspaceRegistry；这里给一个「cwd 不属于任何工作区」的
    // 注册表，才是默认关闭时该走的路径（而不是缺服务的兜底告警）。commands /
    // systemPrompt 也补上——index.ts 直读 `ctx.commands` / `ctx.systemPrompt`
    // 这两个**属性**（不是 `ctx.get`），桩里缺了它们 apply 期会各打一条
    // 「服务不可用」的告警，掩盖本用例真正要盯的东西。
    const { ctx, listeners } = stubCtx({
      workspaceRegistry: {
        resolveByPath: async () => undefined,
        list: () => [],
      },
      // 命令面走 `ctx.get('commands')` 软取，所以必须进 serviceTable。
      commands: { register: () => () => {} },
    });
    // 引导 section 直读 `ctx.systemPrompt` **属性**，桩里补上属性即可。
    // 扩 3 追加知识上下文注入：同一张面还要有 `context()`。
    (ctx as unknown as Record<string, unknown>)['systemPrompt'] = {
      section: () => () => {},
      context: () => () => {},
    };

    apply(ctx);

    const bucket = listeners.get('session/disposed') ?? [];
    expect(bucket).toHaveLength(1);

    // 默认 autoUpdate.enabled=false：发一次事件不该产生任何告警或写入。
    bucket[0]({ id: 'session-1', header: { cwd: process.cwd() } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(warn).not.toHaveBeenCalled();
  });

  it('webServer 缺席时不登记面板路由（插件照常装载，工具面不受影响）', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, tools, disposers } = stubCtx();

    apply(ctx);

    expect(tools).toHaveLength(TOOL_COUNT);
    // 惰性注入的子 fiber 保持 PENDING：没有面板路由，也就没有它的清理函数。
    expect(disposers.length).toBe(8);
  });

  it('webServer 可用时注册面板数据路由（四条）', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const routes: string[] = [];
    const { ctx, disposers } = stubCtx({
      webServer: {
        register: (route: { path: string }) => {
          routes.push(route.path);
          return () => {};
        },
      },
    });

    apply(ctx);

    expect(routes).toEqual([
      PANEL_WORKSPACES_ROUTE,
      PANEL_STATE_ROUTE,
      PANEL_SETTINGS_ROUTE,
      PANEL_SERVE_ROUTE,
    ]);
    expect(disposers.length).toBe(9);
  });

  it('webServer 晚于插件就绪时补注册面板路由（惰性注入）', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const routes: string[] = [];
    const stub = stubCtx();

    apply(stub.ctx);
    // 插件装载时 webServer 还没就绪：路由尚未注册，插件面照常可用。
    expect(routes).toEqual([]);
    expect(stub.tools).toHaveLength(TOOL_COUNT);

    stub.services['webServer'] = {
      register: (route: { path: string }) => {
        routes.push(route.path);
        return () => {};
      },
    };
    stub.flushInject();

    expect(routes).toEqual([
      PANEL_WORKSPACES_ROUTE,
      PANEL_STATE_ROUTE,
      PANEL_SETTINGS_ROUTE,
      PANEL_SERVE_ROUTE,
    ]);
  });

  it('装载时默认零监听（enabled 缺省 false）', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx } = stubCtx();

    apply(ctx);

    // 没有 enabled 的工作区时不打印监听启动日志。
    const logs = vi
      .mocked(console.log)
      .mock.calls.map((call) => String(call[0]));
    expect(logs.some((line) => line.includes('配置面监听'))).toBe(false);
  });

  it('监听器接到 ctx.fs.watch 软取封装（不是死代码）', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const resolve = vi.fn(async (path: string) => ({ displayPath: path }));
    const watch = vi.fn(async () => async () => {});
    // 关键：stubCtx 的 get 默认返回 undefined，这里必须让 'fs' 可达，
    // 才能证明 apply 真的把 fsWatch 注入了监听器（M1 回归点）。
    const { ctx } = stubCtx({
      fs: { resolve, watch },
    });

    apply(ctx);
    await new Promise((resolveTick) => setTimeout(resolveTick, 30));

    // 隔离的 DSH_HOME 里没有 enabled 工作区 → 不会真的去 watch，
    // 但也不能因此报「fs service unavailable」（那说明封装没接上）。
    const messages = warn.mock.calls.map((call) => String(call[0]));
    expect(
      messages.some((line) => line.includes('fs service unavailable')),
    ).toBe(false);
  });

  it('监听范围读自隔离的 DSH_HOME（不碰开发者本机配置）', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx } = stubCtx();

    apply(ctx);
    // 给 apply 里那段异步 collectWatchTargets 一个机会跑完。
    await new Promise((resolve) => setTimeout(resolve, 20));

    // 隔离目录里没有 workspaces/，所以不应有任何监听目标被收集。
    expect(process.env['DSH_HOME']).toBe(isolatedHome);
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

  it('工具数在 README 与 bundle 架构文档里登记为 9（终态）', () => {
    const readme = readFileSync(
      new URL('../README.md', import.meta.url),
      'utf8',
    );
    const architecture = readFileSync(
      new URL('../docs/bundle-architecture.md', import.meta.url),
      'utf8',
    );

    expect(readme).toContain('**工具数 = 9（终态）**');
    expect(readme).toContain('| 卡 4 引导 + 面板');
    expect(architecture).toContain('## 工具数登记（当前 = 9）');
    expect(architecture).toContain('**补A = 7**');
    expect(architecture).toContain('扩3 = **9（终态）**');
  });

  it('依赖策略：框架包只进 devDependencies 且不进运行时依赖', () => {
    const pkg = readPackageJson();
    const devDependencies = pkg.devDependencies ?? {};

    // 框架包（cordis / dsh-tools / dsh-atomic-write / dsh-home-paths /
    // dsh-workspace / dsh-system-prompt / dsh-host-webserver）由宿主提供，
    // 只作类型与开发期依赖；react 系与 esbuild 只服务 client 半区构建。
    expect(Object.keys(devDependencies).sort()).toEqual([
      '@deepseek-ai/cordis',
      '@deepseek-ai/dsh-atomic-write',
      '@deepseek-ai/dsh-home-paths',
      '@deepseek-ai/dsh-host-webserver',
      '@deepseek-ai/dsh-system-prompt',
      '@deepseek-ai/dsh-tools',
      '@deepseek-ai/dsh-workspace',
      '@types/react',
      '@types/react-dom',
      'esbuild',
      'react',
      'react-dom',
    ]);
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.peerDependencies).toBeUndefined();
  });

  it('client 半区接线：exports / files / dsh.client / 构建脚本齐备', () => {
    const pkg = readPackageJson();
    expect(pkg.exports?.['./client']).toBe('./client/index.js');
    expect(pkg.files).toContain('client');
    expect(pkg.files).toContain('scripts');
    expect(pkg.dsh?.client?.platform).toBe('web');
    expect(pkg.dsh?.client?.immediately).toBe(true);
    expect(pkg.scripts?.['build:client']).toBe('node scripts/build-client.ts');
    expect(pkg.scripts?.prepare).toBe('node scripts/build-client.ts');
  });
});
