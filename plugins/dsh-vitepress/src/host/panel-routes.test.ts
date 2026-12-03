/**
 * 面板数据通道的契约测试（host 半区）。
 *
 * 覆盖三块：补丁解析的**严格白名单**、状态合并（登记 + 运行态）、
 * 路由行为（跨工作区隔离、错误码、软取降级）。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import type { Context } from '@deepseek-ai/cordis';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PANEL_SERVE_ROUTE,
  PANEL_SETTINGS_ROUTE,
  PANEL_STATE_ROUTE,
  PANEL_WORKSPACES_ROUTE,
  parseServeCommand,
  parseSettingsPatch,
  registerPanelRoutes,
  toPanelState,
} from './panel-routes.ts';
import {
  resolveConfigDir,
  updateWorkspaceUnit,
  type VitePressProject,
  type WorkspaceUnit,
} from '../store.ts';
import type { ServeHandle, ServeManager } from '../process.ts';

/** 已注册的路由。 */
interface RouteEntry {
  kind: 'exact' | 'prefix';
  path: string;
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
}

/** 假响应体收集器。 */
interface FakeResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  setHeader(name: string, value: string): void;
  end(payload?: string): void;
}

/** 构造假响应。 */
function fakeResponse(): FakeResponse {
  const res: FakeResponse = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(name, value) {
      res.headers[name.toLowerCase()] = value;
    },
    end(payload) {
      res.body = payload ?? '';
    },
  };
  return res;
}

/** 构造假请求（body 为 JSON 字符串）。 */
function fakeRequest(options: {
  url: string;
  method?: string;
  body?: unknown;
}): IncomingMessage {
  const payload =
    options.body === undefined ? '' : JSON.stringify(options.body);
  const stream = Readable.from([payload]) as unknown as IncomingMessage;
  Object.assign(stream, {
    url: options.url,
    method: options.method ?? 'GET',
  });
  return stream;
}

/** 调一次路由并取回解析后的响应。 */
async function callRoute(
  route: RouteEntry,
  req: IncomingMessage,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = fakeResponse();
  await route.handler(req, res as unknown as ServerResponse);
  return {
    status: res.statusCode,
    body:
      res.body === '' ? {} : (JSON.parse(res.body) as Record<string, unknown>),
  };
}

/** 最小 cordis 上下文：只实现软取。 */
function stubCtx(services: Record<string, unknown> = {}): Context {
  return {
    get: (key: string): unknown => services[key],
  } as unknown as Context;
}

/** 收集注册到的路由表。 */
function collector(): {
  routes: RouteEntry[];
  server: { register(route: RouteEntry): () => void };
} {
  const routes: RouteEntry[] = [];
  return {
    routes,
    server: {
      register(route: RouteEntry): () => void {
        routes.push(route);
        return () => {
          const index = routes.indexOf(route);
          if (index >= 0) routes.splice(index, 1);
        };
      },
    },
  };
}

/** 假进程管理器。 */
function fakeManager(): ServeManager & { handles: ServeHandle[] } {
  const handles: ServeHandle[] = [];
  return {
    handles,
    async start(input): Promise<ServeHandle> {
      const handle: ServeHandle = {
        root: input.root,
        docsRoot: input.docsRoot,
        mode: input.mode,
        port: input.port ?? 5173,
        url: input.mode === 'dev' ? 'http://localhost:5173/' : undefined,
        pid: 4321,
        startedAt: '2026-12-03T00:00:00.000Z',
      };
      handles.push(handle);
      return handle;
    },
    async stop(root: string): Promise<boolean> {
      const index = handles.findIndex((handle) => handle.root === root);
      if (index < 0) return false;
      handles.splice(index, 1);
      return true;
    },
    status(root?: string): ServeHandle[] {
      return root === undefined
        ? [...handles]
        : handles.filter((handle) => handle.root === root);
    },
    async stopAll(): Promise<void> {
      handles.length = 0;
    },
  };
}

/** 构造一个工作区单元（只填面板关心的字段）。 */
function fakeUnit(overrides: Partial<WorkspaceUnit> = {}): WorkspaceUnit {
  return {
    schemaVersion: 1,
    workspaceId: 'ws-1',
    workspacePath: 'E:\\w',
    updatedAt: '2026-12-03T00:00:00.000Z',
    probed: null,
    askedCreate: false,
    projects: [],
    enabled: false,
    autoUpdate: { enabled: false },
    knowledge: { enabled: false, exportEnabled: false, tokenBudget: 1200 },
    defaultTheme: 'default',
    i18n: { enabled: false },
    customContext: {},
    ...overrides,
  };
}

let isolatedHome: string | undefined;
let previousDshHome: string | undefined;

beforeEach(async () => {
  previousDshHome = process.env['DSH_HOME'];
  isolatedHome = await mkdtemp(join(tmpdir(), 'dsh-vitepress-panel-'));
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

describe('面板设置补丁解析', () => {
  it('未知键直接报错而不是静默丢弃', () => {
    expect(() => parseSettingsPatch({ enabled: true, oops: 1 })).toThrow(
      /unknown settings key/,
    );
  });

  it('enabled 必须是布尔', () => {
    expect(() => parseSettingsPatch({ enabled: 'yes' })).toThrow(
      /enabled must be a boolean/,
    );
  });

  it('defaultTheme 必须是非空字符串', () => {
    expect(() => parseSettingsPatch({ defaultTheme: '  ' })).toThrow(
      /defaultTheme must be a non-empty string/,
    );
  });

  it('knowledge 三件套逐项校验类型', () => {
    expect(() => parseSettingsPatch({ knowledge: { enabled: 'on' } })).toThrow(
      /knowledge.enabled must be a boolean/,
    );
    expect(() =>
      parseSettingsPatch({ knowledge: { exportEnabled: 1 } }),
    ).toThrow(/knowledge.exportEnabled must be a boolean/);
    expect(() => parseSettingsPatch({ knowledge: { tokenBudget: 0 } })).toThrow(
      /knowledge.tokenBudget must be a positive number/,
    );
  });

  it('合法补丁原样透出（空白主题会先 trim）', () => {
    expect(
      parseSettingsPatch({
        enabled: true,
        defaultTheme: '  vitepress-theme  ',
        i18n: { enabled: true },
        knowledge: { enabled: true, tokenBudget: 800.4 },
      }),
    ).toEqual({
      enabled: true,
      defaultTheme: 'vitepress-theme',
      i18n: { enabled: true },
      knowledge: { enabled: true, tokenBudget: 800 },
    });
  });

  it('autoUpdate 只放行 enabled，confirmed/pending 归插件自己管', () => {
    expect(parseSettingsPatch({ autoUpdate: { enabled: true } })).toEqual({
      autoUpdate: { enabled: true },
    });
    // 确认结果与待办标记是插件内部状态，面板传进来必须被拒（而不是静默接受）。
    expect(() =>
      parseSettingsPatch({ autoUpdate: { confirmed: true } }),
    ).toThrow(/unknown autoUpdate key: confirmed/);
    expect(() => parseSettingsPatch({ autoUpdate: { pending: null } })).toThrow(
      /unknown autoUpdate key: pending/,
    );
    expect(() =>
      parseSettingsPatch({ autoUpdate: { enabled: 'yes' } }),
    ).toThrow(/autoUpdate.enabled must be a boolean/);
  });

  it('非对象载荷报错', () => {
    expect(() => parseSettingsPatch([1])).toThrow(/must be an object/);
  });
});

describe('面板进程命令解析', () => {
  it('动作必须是 start/stop/status', () => {
    expect(() =>
      parseServeCommand({ action: 'restart', root: 'E:\\w' }),
    ).toThrow(/action must be start, stop or status/);
  });

  it('root 必须是非空字符串', () => {
    expect(() => parseServeCommand({ action: 'stop', root: '' })).toThrow(
      /root must be a non-empty string/,
    );
  });

  it('模式与端口逐项校验', () => {
    expect(() =>
      parseServeCommand({ action: 'start', root: 'E:\\w', mode: 'serve' }),
    ).toThrow(/mode must be dev or preview/);
    expect(() =>
      parseServeCommand({ action: 'start', root: 'E:\\w', port: 70000 }),
    ).toThrow(/port must be an integer between 1 and 65535/);
  });

  it('未知键报错（面板传错字段名不能被静默吞掉）', () => {
    expect(() =>
      parseServeCommand({ action: 'stop', root: 'E:\\w', modee: 'dev' }),
    ).toThrow(/unknown serve key/);
  });
});

describe('面板状态合并', () => {
  it('运行中的项目带上端口与 URL，未运行的标为未运行', () => {
    const projects: VitePressProject[] = [
      { root: 'E:\\a', docsRoot: 'docs', mode: 'dev' },
      { root: 'E:\\b', docsRoot: 'docs', mode: 'preview' },
    ];
    const state = toPanelState('ws-1', fakeUnit({ projects }), [
      {
        root: 'E:\\a',
        docsRoot: 'docs',
        mode: 'dev',
        port: 5173,
        url: 'http://localhost:5173/',
        pid: 99,
        startedAt: '2026-12-03T00:00:00.000Z',
      },
    ]);

    expect(state.projects[0]).toMatchObject({
      running: true,
      runningPort: 5173,
      url: 'http://localhost:5173/',
      pid: 99,
    });
    expect(state.projects[1]).toMatchObject({ running: false });
    expect(state.projects[1].url).toBeUndefined();
  });

  it('知识桥接的索引条目数在扩3 落地前为 null', () => {
    const state = toPanelState('ws-1', fakeUnit(), []);

    expect(state.knowledge.indexedCount).toBeNull();
    expect(state.knowledge.tokenBudget).toBe(1200);
  });

  it('自动更新状态带出开关、确认结果与待办', () => {
    const pending = { at: '2026-12-03T01:02:03.000Z', files: ['docs/a.md'] };
    const state = toPanelState(
      'ws-1',
      fakeUnit({ autoUpdate: { enabled: true, confirmed: false, pending } }),
      [],
    );

    expect(state.autoUpdate).toEqual({
      enabled: true,
      confirmed: false,
      pending,
    });

    // 缺省单元：默认关、无确认、无待办——面板据此渲染成「关闭」。
    const defaults = toPanelState('ws-1', fakeUnit(), []);
    expect(defaults.autoUpdate.enabled).toBe(false);
    expect(defaults.autoUpdate.pending).toBeNull();
  });
});

describe('面板路由', () => {
  it('webServer 不可用时只告警并跳过注册（工具面不受影响）', () => {
    const warn = vi.fn();

    const disposers = registerPanelRoutes(stubCtx(), warn);

    expect(disposers).toHaveLength(0);
    expect(warn.mock.calls[0]?.[0]).toContain('webServer 服务不可用');
  });

  it('注册四条路由（工作区列表 / 状态 / 设置 / 进程起停）', () => {
    const { routes, server } = collector();

    registerPanelRoutes(stubCtx({ webServer: server }), () => {});

    expect(routes.map((route) => route.path)).toEqual([
      PANEL_WORKSPACES_ROUTE,
      PANEL_STATE_ROUTE,
      PANEL_SETTINGS_ROUTE,
      PANEL_SERVE_ROUTE,
    ]);
  });

  it('工作区列表在注册表缺失时返回 available=false', async () => {
    const { routes, server } = collector();
    registerPanelRoutes(stubCtx({ webServer: server }), () => {});
    const route = routes[0] as RouteEntry;

    const missing = await callRoute(route, fakeRequest({ url: '/x' }));
    expect(missing.status).toBe(200);
    expect(missing.body['available']).toBe(false);
    expect(missing.body['workspaces']).toEqual([]);

    const withRegistry = collector();
    registerPanelRoutes(
      stubCtx({
        webServer: withRegistry.server,
        workspaceRegistry: {
          list: () => [{ id: 'ws-1', path: 'E:\\w', title: 'demo' }],
        },
      }),
      () => {},
    );
    const listed = await callRoute(
      withRegistry.routes[0] as RouteEntry,
      fakeRequest({ url: '/x' }),
    );
    expect(listed.body['available']).toBe(true);
    expect(listed.body['workspaces']).toEqual([
      { id: 'ws-1', path: 'E:\\w', title: 'demo' },
    ]);
  });

  it('状态路由缺 workspaceId 返回 400', async () => {
    const { routes, server } = collector();
    registerPanelRoutes(stubCtx({ webServer: server }), () => {}, {
      manager: fakeManager(),
    });
    const route = routes.find(
      (item) => item.path === PANEL_STATE_ROUTE,
    ) as RouteEntry;

    const response = await callRoute(
      route,
      fakeRequest({ url: `${PANEL_STATE_ROUTE}` }),
    );

    expect(response.status).toBe(400);
    expect(String(response.body['error'])).toContain('workspaceId');
  });

  it('设置路由写入工作区单元并回显新状态', async () => {
    const { routes, server } = collector();
    registerPanelRoutes(stubCtx({ webServer: server }), () => {}, {
      manager: fakeManager(),
    });
    const route = routes.find(
      (item) => item.path === PANEL_SETTINGS_ROUTE,
    ) as RouteEntry;

    const response = await callRoute(
      route,
      fakeRequest({
        url: `${PANEL_SETTINGS_ROUTE}?workspaceId=ws-1`,
        method: 'POST',
        body: {
          enabled: true,
          defaultTheme: 'vitepress-theme',
          knowledge: { enabled: true, exportEnabled: true, tokenBudget: 900 },
        },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.body['enabled']).toBe(true);
    expect(response.body['defaultTheme']).toBe('vitepress-theme');
    expect(response.body['knowledge']).toMatchObject({
      enabled: true,
      exportEnabled: true,
      tokenBudget: 900,
    });

    // 落盘复核：面板只写设置面，不碰 probed / askedCreate / projects。
    const unit = await updateWorkspaceUnit(
      resolveConfigDir(),
      'ws-1',
      () => {},
    );
    expect(unit.enabled).toBe(true);
    expect(unit.probed).toBeNull();
    expect(unit.askedCreate).toBe(false);
    expect(unit.projects).toEqual([]);
  });

  it('设置路由拒绝未知字段（400）', async () => {
    const { routes, server } = collector();
    registerPanelRoutes(stubCtx({ webServer: server }), () => {}, {
      manager: fakeManager(),
    });
    const route = routes.find(
      (item) => item.path === PANEL_SETTINGS_ROUTE,
    ) as RouteEntry;

    const response = await callRoute(
      route,
      fakeRequest({
        url: `${PANEL_SETTINGS_ROUTE}?workspaceId=ws-1`,
        method: 'POST',
        body: { enabled: true, projects: [] },
      }),
    );

    expect(response.status).toBe(400);
    expect(String(response.body['error'])).toContain('unknown settings key');
  });

  it('进程路由拒绝未登记在本工作区的项目（跨工作区隔离）', async () => {
    const { routes, server } = collector();
    registerPanelRoutes(stubCtx({ webServer: server }), () => {}, {
      manager: fakeManager(),
    });
    const route = routes.find(
      (item) => item.path === PANEL_SERVE_ROUTE,
    ) as RouteEntry;

    const response = await callRoute(
      route,
      fakeRequest({
        url: `${PANEL_SERVE_ROUTE}?workspaceId=ws-1`,
        method: 'POST',
        body: { action: 'start', root: 'E:\\other' },
      }),
    );

    expect(response.status).toBe(404);
    expect(String(response.body['error'])).toContain('not registered');
  });

  it('进程路由按登记项目起停并回显句柄', async () => {
    const { routes, server } = collector();
    const manager = fakeManager();
    registerPanelRoutes(stubCtx({ webServer: server }), () => {}, { manager });
    // 先把项目登记进 ws-1。
    await updateWorkspaceUnit(resolveConfigDir(), 'ws-1', (document) => {
      document.projects = [{ root: 'E:\\w', docsRoot: 'docs', mode: 'dev' }];
    });
    const route = routes.find(
      (item) => item.path === PANEL_SERVE_ROUTE,
    ) as RouteEntry;

    const started = await callRoute(
      route,
      fakeRequest({
        url: `${PANEL_SERVE_ROUTE}?workspaceId=ws-1`,
        method: 'POST',
        body: { action: 'start', root: 'E:\\w' },
      }),
    );
    expect(started.status).toBe(200);
    expect(started.body['action']).toBe('start');
    expect(started.body['port']).toBe(5173);

    const status = await callRoute(
      route,
      fakeRequest({
        url: `${PANEL_SERVE_ROUTE}?workspaceId=ws-1`,
        method: 'POST',
        body: { action: 'status', root: 'E:\\w' },
      }),
    );
    expect(status.body['running']).toBe(true);

    const stopped = await callRoute(
      route,
      fakeRequest({
        url: `${PANEL_SERVE_ROUTE}?workspaceId=ws-1`,
        method: 'POST',
        body: { action: 'stop', root: 'E:\\w' },
      }),
    );
    expect(stopped.body['stopped']).toBe(true);
  });
});
