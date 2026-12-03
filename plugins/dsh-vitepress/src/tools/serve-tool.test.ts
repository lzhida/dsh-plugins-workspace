/**
 * `vitepress_serve` 工具的契约测试。
 *
 * 进程管理器全部注入假实现，**不真的 spawn**；配置目录注入临时目录，不碰
 * 真实 `~/.dsh`。测试关注工具层的三件事：工作区作用域校验、参数校验、
 * 动作语义（start/stop/status）。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ServeHandle, ServeManager } from '../process.ts';
import { updateWorkspaceUnit } from '../store.ts';
import { createServeTool, SERVE_TOOL } from './serve-tool.ts';
import type { WorkspaceFace } from './project-tools.ts';

const temps: string[] = [];

/** 建一个临时配置目录。 */
async function makeConfigDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vitepress-serve-'));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of temps.splice(0, temps.length)) {
    await rm(dir, { recursive: true, force: true });
  }
});

/** 假工作区注册表（严格相等，对齐真实注册表的 realpath 语义）。 */
function fakeWorkspaces(
  entries: Array<{ id: string; path: string }>,
): WorkspaceFace {
  return {
    async resolveByPath(path: string) {
      return entries.find((entry) => entry.path === path);
    },
    list: () => entries,
  };
}

/** 最小 cordis 上下文。 */
function fakeCtx(workspaces?: WorkspaceFace): Context {
  return {
    get: (key: string) =>
      key === 'workspaceRegistry' ? workspaces : undefined,
    effect: () => () => {},
    tools: { register: () => () => {} },
  } as unknown as Context;
}

/** 假执行上下文（带会话 cwd）。 */
function fakeExec(cwd?: string): ToolRunContext {
  return {
    callId: 'call-1',
    name: SERVE_TOOL,
    arguments: {},
    signal: new AbortController().signal,
    ...(cwd === undefined ? {} : { agent: { session: { header: { cwd } } } }),
  } as unknown as ToolRunContext;
}

/** 假进程管理器：记录调用，不 spawn。 */
function fakeManager(overrides: Partial<ServeManager> = {}): {
  manager: ServeManager;
  starts: Array<{ root: string; docsRoot: string; mode: string }>;
  stops: string[];
} {
  const starts: Array<{ root: string; docsRoot: string; mode: string }> = [];
  const stops: string[] = [];
  const handles = new Map<string, ServeHandle>();

  const manager: ServeManager = {
    async start(input) {
      starts.push({
        root: input.root,
        docsRoot: input.docsRoot,
        mode: input.mode,
      });
      const handle: ServeHandle = {
        root: input.root,
        docsRoot: input.docsRoot,
        mode: input.mode,
        port: input.port ?? 5173,
        url: `http://localhost:${input.port ?? 5173}/`,
        pid: 4321,
        startedAt: '2026-12-03T00:00:00.000Z',
      };
      handles.set(input.root, handle);
      return handle;
    },
    async stop(root) {
      stops.push(root);
      return handles.delete(root);
    },
    status(root) {
      if (root !== undefined) {
        const handle = handles.get(root);
        return handle === undefined ? [] : [handle];
      }
      return [...handles.values()];
    },
    async stopAll() {
      handles.clear();
    },
    ...overrides,
  };
  return { manager, starts, stops };
}

/** 取工具并直接调 execute。 */
function serveTool(
  ctx: Context,
  manager: ServeManager,
  configDir: string,
): ToolDefinition {
  return createServeTool(ctx, manager, {
    configDir: () => configDir,
    warn: () => {},
  });
}

/** 登记一个项目到临时配置目录。 */
async function registerProject(
  configDir: string,
  workspaceId: string,
  root: string,
  docsRoot = 'docs',
  mode: 'dev' | 'preview' = 'dev',
): Promise<void> {
  await updateWorkspaceUnit(configDir, workspaceId, (document) => {
    document.projects = [{ root, docsRoot, mode }];
    document.workspacePath = root;
  });
}

const WS = 'ws-serve';
const ROOT = 'E:\\repo\\docs-site';
const CWD = 'E:\\repo';

describe('dsh-vitepress', () => {
  describe('vitepress_serve', () => {
    it('工具名与描述写明不受 enabled 限制', () => {
      const tool = serveTool(fakeCtx(), fakeManager().manager, 'E:\\cfg');
      expect(tool.name).toBe('vitepress_serve');
      expect(String(tool.description)).toContain('enabled');
    });

    it('start 按登记项目的 mode 与 docsRoot 启动', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT, 'docs', 'dev');
      const { manager, starts } = fakeManager();
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      const result = await tool.execute(
        { action: 'start', root: ROOT },
        fakeExec(CWD),
      );

      expect(starts).toEqual([{ root: ROOT, docsRoot: 'docs', mode: 'dev' }]);
      expect((result as { started: boolean }).started).toBe(true);
    });

    it('start 可用 mode 参数覆盖登记值', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT, 'docs', 'dev');
      const { manager, starts } = fakeManager();
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      await tool.execute(
        { action: 'start', root: ROOT, mode: 'preview' },
        fakeExec(CWD),
      );

      expect(starts[0]?.mode).toBe('preview');
    });

    it('start 透传偏好端口', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const { manager, starts } = fakeManager();
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      const result = await tool.execute(
        { action: 'start', root: ROOT, port: 6001 },
        fakeExec(CWD),
      );

      expect(starts).toHaveLength(1);
      expect((result as { port: number }).port).toBe(6001);
    });

    it('start 拒绝非法 port', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute(
          { action: 'start', root: ROOT, port: 70000 },
          fakeExec(CWD),
        ),
      ).rejects.toThrow(/port/);
    });

    it('start 拒绝非法 mode', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute(
          { action: 'start', root: ROOT, mode: 'build' },
          fakeExec(CWD),
        ),
      ).rejects.toThrow(/mode/);
    });

    it('start 拒绝相对 root（语义取决于进程 cwd）', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute({ action: 'start', root: 'docs-site' }, fakeExec(CWD)),
      ).rejects.toThrow(/绝对路径/);
    });

    it('跨工作区 root 返回 notInWorkspace（不越权执行）', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, 'other-ws', ROOT);
      const { manager, starts } = fakeManager();
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      await expect(
        tool.execute({ action: 'start', root: ROOT }, fakeExec(CWD)),
      ).rejects.toThrow(/notInWorkspace/);
      expect(starts).toHaveLength(0);
    });

    it('未登记的 root 返回 notInWorkspace', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute(
          { action: 'start', root: 'E:\\repo\\other-site' },
          fakeExec(CWD),
        ),
      ).rejects.toThrow(/notInWorkspace/);
    });

    it('会话 cwd 无法解析工作区时给出明确错误', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute(
          { action: 'start', root: ROOT },
          fakeExec('E:\\elsewhere'),
        ),
      ).rejects.toThrow(/工作区/);
    });

    it('stop 未运行时返回 stopped=false 且 reason=notRunning', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      const result = (await tool.execute(
        { action: 'stop', root: ROOT },
        fakeExec(CWD),
      )) as { stopped: boolean; reason: string };

      expect(result.stopped).toBe(false);
      expect(result.reason).toBe('notRunning');
    });

    it('stop 运行中的进程返回 stopped=true', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const { manager, stops } = fakeManager();
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      await tool.execute({ action: 'start', root: ROOT }, fakeExec(CWD));
      const result = (await tool.execute(
        { action: 'stop', root: ROOT },
        fakeExec(CWD),
      )) as { stopped: boolean };

      expect(result.stopped).toBe(true);
      expect(stops).toContain(ROOT);
    });

    it('stop 返回的是实际运行端口而非登记端口', async () => {
      const configDir = await makeConfigDir();
      // 登记时没有 port 字段；实际启动用了 6123。
      await registerProject(configDir, WS, ROOT);
      const { manager } = fakeManager();
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      await tool.execute(
        { action: 'start', root: ROOT, port: 6123 },
        fakeExec(CWD),
      );
      const result = (await tool.execute(
        { action: 'stop', root: ROOT },
        fakeExec(CWD),
      )) as { stopped: boolean; url: string; port: number };

      expect(result.stopped).toBe(true);
      expect(result.port).toBe(6123);
      expect(result.url).toBe('http://localhost:6123/');
    });

    it('status 缺省列出全部运行中进程', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const { manager } = fakeManager();
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      await tool.execute({ action: 'start', root: ROOT }, fakeExec(CWD));
      const result = (await tool.execute(
        { action: 'status' },
        fakeExec(CWD),
      )) as { processes: ServeHandle[] };

      expect(result.processes).toHaveLength(1);
      expect(result.processes[0]?.root).toBe(ROOT);
    });

    it('status 带 root 时只查该项目', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      const result = (await tool.execute(
        { action: 'status', root: ROOT },
        fakeExec(CWD),
      )) as { processes: ServeHandle[] };

      expect(result.processes).toEqual([]);
    });

    it('status 缺省只列当前工作区的进程（不泄露别的工作区）', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, WS, ROOT);
      const otherRoot = 'E:\\other\\docs-site';
      const { manager } = fakeManager();
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      await tool.execute({ action: 'start', root: ROOT }, fakeExec(CWD));
      // 模拟另一个工作区的进程也在跑（直接写进同一个 manager）。
      await manager.start({
        root: otherRoot,
        docsRoot: 'docs',
        mode: 'dev',
      });

      const result = (await tool.execute(
        { action: 'status' },
        fakeExec(CWD),
      )) as { processes: ServeHandle[] };

      // 只应看到本工作区登记的 ROOT。
      expect(result.processes.map((handle) => handle.root)).toEqual([ROOT]);
    });

    it('status 对未登记 / 跨工作区 root 返回 notInWorkspace', async () => {
      const configDir = await makeConfigDir();
      await registerProject(configDir, 'other-ws', ROOT);
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute({ action: 'status', root: ROOT }, fakeExec(CWD)),
      ).rejects.toThrow(/notInWorkspace/);
    });

    it('非法 action 被拒绝', async () => {
      const configDir = await makeConfigDir();
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute({ action: 'restart', root: ROOT }, fakeExec(CWD)),
      ).rejects.toThrow(/action/);
    });

    it('start 缺少 root 时给出明确错误', async () => {
      const configDir = await makeConfigDir();
      const tool = serveTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute({ action: 'start' }, fakeExec(CWD)),
      ).rejects.toThrow(/root/);
    });

    it('json 输出根被宿主归一为 {}', () => {
      const tool = serveTool(fakeCtx(), fakeManager().manager, 'E:\\cfg');
      expect(tool.output.schema).toEqual({});
    });
  });
});
