/**
 * `vitepress_build` 工具的契约测试。
 *
 * 构建管理器全部注入假实现，**不真的 spawn vitepress**；配置目录注入临时目录，
 * 不碰真实 `~/.dsh`。测试盯三件事：工作区作用域、参数与越界校验、结果形状。
 */
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  BuildManager,
  BuildRunInput,
  BuildRunResult,
} from '../build-process.ts';
import { BUILD_FAILURE_CAUSES } from '../build.ts';
import { updateWorkspaceUnit } from '../store.ts';
import { createBuildTool, BUILD_TOOL } from './build-tool.ts';
import type { WorkspaceFace } from './project-tools.ts';

const temps: string[] = [];

/** 建一个临时配置目录。 */
async function makeConfigDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vitepress-build-cfg-'));
  temps.push(dir);
  return dir;
}

/** 建一个临时项目根，带 docs/.vitepress/{dist,cache}。 */
async function makeProjectRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-vitepress-build-root-'));
  temps.push(root);
  await mkdir(join(root, 'docs', '.vitepress', 'dist'), { recursive: true });
  await mkdir(join(root, 'docs', '.vitepress', 'cache'), { recursive: true });
  return root;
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
    name: BUILD_TOOL,
    arguments: {},
    signal: new AbortController().signal,
    ...(cwd === undefined ? {} : { agent: { session: { header: { cwd } } } }),
  } as unknown as ToolRunContext;
}

/** 假构建管理器：记录调用，返回预置结果。 */
function fakeManager(overrides: Partial<BuildRunResult> = {}): {
  manager: BuildManager;
  runs: BuildRunInput[];
} {
  const runs: BuildRunInput[] = [];
  const manager: BuildManager = {
    async run(input) {
      runs.push(input);
      return {
        ok: true,
        root: input.root,
        docsRoot: input.docsRoot,
        outDir: input.outDir,
        durationMs: 12,
        exitCode: 0,
        timedOut: false,
        aborted: false,
        dependencyMissing: false,
        warnings: [],
        deadLinks: [],
        errors: [],
        stderrTail: '',
        stdoutTail: '',
        ...overrides,
      };
    },
    async stopAll() {},
  };
  return { manager, runs };
}

/** 登记一个项目到临时配置目录。 */
async function registerProject(
  configDir: string,
  workspaceId: string,
  root: string,
  docsRoot = 'docs',
): Promise<void> {
  await updateWorkspaceUnit(configDir, workspaceId, (document) => {
    document.projects = [{ root, docsRoot, mode: 'dev' }];
    document.workspacePath = root;
  });
}

/** 组装工具。 */
function buildTool(
  ctx: Context,
  manager: BuildManager | undefined,
  configDir: string,
): ToolDefinition {
  return createBuildTool(ctx, {
    configDir: () => configDir,
    warn: () => {},
    ...(manager === undefined ? {} : { manager }),
  });
}

const WS = 'ws-build';
const CWD = 'E:\\repo';

describe('dsh-vitepress', () => {
  describe('vitepress_build', () => {
    it('工具名是 vitepress_build', () => {
      const tool = buildTool(fakeCtx(), fakeManager().manager, 'E:\\cfg');
      expect(tool.name).toBe('vitepress_build');
      expect(String(tool.description)).toContain('enabled');
    });

    it('action 必须是 build / clean', async () => {
      const configDir = await makeConfigDir();
      const tool = buildTool(fakeCtx(), fakeManager().manager, configDir);

      // 宿主先按 schema 的 enum 拦一道，工具体自己的校验是第二道防线。
      await expect(
        tool.execute({ action: 'preview', root: 'E:\\repo' }, fakeExec(CWD)),
      ).rejects.toThrow(/action/);
    });

    it('root 必须是绝对路径', async () => {
      const configDir = await makeConfigDir();
      const tool = buildTool(fakeCtx(), fakeManager().manager, configDir);

      await expect(
        tool.execute({ action: 'build', root: 'relative/root' }, fakeExec(CWD)),
      ).rejects.toThrow(/绝对路径/);
    });

    it('跨工作区的项目返回 notInWorkspace', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      // 会话 cwd 落在另一个工作区下，那个工作区没有登记这个项目。
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: 'ws-other', path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute({ action: 'build', root }, fakeExec(CWD)),
      ).rejects.toThrow(/notInWorkspace/);
    });

    it('未登记的 root 返回 notInWorkspace', async () => {
      const configDir = await makeConfigDir();
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute(
          { action: 'build', root: 'E:\\repo\\not-registered' },
          fakeExec(CWD),
        ),
      ).rejects.toThrow(/notInWorkspace/);
    });

    it('构建成功时返回 ok / outDir / durationMs / warnings / deadLinks / errors', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const { manager, runs } = fakeManager({
        warnings: ['[warning] (!) watch out'],
        deadLinks: ['guide/a.md -> /guide/b'],
        stderrTail: 'some stderr tail',
      });
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      const result = (await tool.execute(
        { action: 'build', root },
        fakeExec(CWD),
      )) as Record<string, unknown>;

      expect(result['ok']).toBe(true);
      expect(result['outDir']).toBe(join(root, 'docs', '.vitepress', 'dist'));
      expect(typeof result['durationMs']).toBe('number');
      // 结构化字段必须原样透传：deadLinks 逐条相等；warnings 里能看到
      // 管理器给出的那条（preflight 条目会合并进同一数组）。
      expect(result['deadLinks']).toEqual(['guide/a.md -> /guide/b']);
      expect(result['warnings']).toContain('[warning] (!) watch out');
      expect(result['errors']).toEqual([]);
      expect(runs[0]?.docsRoot).toBe('docs');
    });

    it('预检发现只进 warnings，不阻断构建', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      const result = (await tool.execute(
        { action: 'build', root },
        fakeExec(CWD),
      )) as { ok: boolean; warnings: string[] };

      expect(result.ok).toBe(true);
      expect(result.warnings.some((w) => w.includes('config-missing'))).toBe(
        true,
      );
    });

    it('构建失败时给出四条常见原因', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const { manager } = fakeManager({
        ok: false,
        exitCode: 1,
        errors: ['构建失败，退出码 1'],
        stderrTail: 'boom',
      });
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      const result = (await tool.execute(
        { action: 'build', root },
        fakeExec(CWD),
      )) as { ok: boolean; causes: string[]; stderrTail: string };

      expect(result.ok).toBe(false);
      // 四条原因必须与预置文案逐条一致，不能只数个数（文案漂移测试要红）。
      expect(result.causes).toEqual([...BUILD_FAILURE_CAUSES]);
      expect(result.stderrTail).toBe('boom');
    });

    it('timeoutMs 必须是正整数', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute({ action: 'build', root, timeoutMs: 0 }, fakeExec(CWD)),
      ).rejects.toThrow(/timeoutMs/);
    });

    it('timeoutMs 会透传给构建管理器', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const { manager, runs } = fakeManager();
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        manager,
        configDir,
      );

      await tool.execute(
        { action: 'build', root, timeoutMs: 1234 },
        fakeExec(CWD),
      );

      expect(runs[0]?.timeoutMs).toBe(1234);
    });

    it('timedOut / aborted 结果原样映射进工具返回体', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const timeoutTool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager({
          ok: false,
          exitCode: null,
          timedOut: true,
          reason: '构建超过 1000ms 超时，已终止整个进程树',
        }).manager,
        configDir,
      );
      const timedOut = (await timeoutTool.execute(
        { action: 'build', root, timeoutMs: 1000 },
        fakeExec(CWD),
      )) as Record<string, unknown>;
      expect(timedOut['timedOut']).toBe(true);
      expect(timedOut['aborted']).toBe(false);
      expect(timedOut['exitCode']).toBeNull();

      const abortTool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager({
          ok: false,
          exitCode: null,
          aborted: true,
          reason: '构建已取消（收到 abort 信号）',
        }).manager,
        configDir,
      );
      const aborted = (await abortTool.execute(
        { action: 'build', root },
        fakeExec(CWD),
      )) as Record<string, unknown>;
      expect(aborted['aborted']).toBe(true);
      expect(aborted['timedOut']).toBe(false);
      expect(aborted['exitCode']).toBeNull();
    });

    it('未注入构建管理器时明确报错', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        undefined,
        configDir,
      );

      await expect(
        tool.execute({ action: 'build', root }, fakeExec(CWD)),
      ).rejects.toThrow(/构建管理器未注入/);
    });

    it('clean 只删 docsRoot 内的 dist 与 cache', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      const result = (await tool.execute(
        { action: 'clean', root },
        fakeExec(CWD),
      )) as {
        ok: boolean;
        removed: string[];
        skipped: string[];
        errors: string[];
      };

      expect(result.ok).toBe(true);
      expect(result.errors).toEqual([]);
      expect(result.removed).toEqual(['.vitepress/dist', '.vitepress/cache']);
      expect(result.skipped).toEqual([]);
      await expect(
        stat(join(root, 'docs', '.vitepress', 'dist')),
      ).rejects.toThrow();
    });

    it('clean 指定 target=dist 时 cache 记为 skipped 且不被删', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      const result = (await tool.execute(
        { action: 'clean', root, target: 'dist' },
        fakeExec(CWD),
      )) as { removed: string[]; skipped: string[] };

      expect(result.removed).toEqual(['.vitepress/dist']);
      expect(result.skipped).toEqual(['.vitepress/cache']);
      await expect(
        stat(join(root, 'docs', '.vitepress', 'cache')),
      ).resolves.toBeTruthy();
    });

    it('clean 目标本来就不存在时记为 absent 而非 removed', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      // 预先删掉 cache，模拟「只有 dist 被构建过」的真实情形。
      await rm(join(root, 'docs', '.vitepress', 'cache'), {
        recursive: true,
        force: true,
      });
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      const result = (await tool.execute(
        { action: 'clean', root },
        fakeExec(CWD),
      )) as {
        ok: boolean;
        removed: string[];
        absent: string[];
        skipped: string[];
      };

      expect(result.ok).toBe(true);
      // 只有真删掉的才进 removed；本来就不存在的进 absent，绝不虚报删除。
      expect(result.removed).toEqual(['.vitepress/dist']);
      expect(result.absent).toEqual(['.vitepress/cache']);
      expect(result.skipped).toEqual([]);
    });

    it('clean 目标全部不存在时 removed 为空', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      await rm(join(root, 'docs', '.vitepress'), {
        recursive: true,
        force: true,
      });
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      const result = (await tool.execute(
        { action: 'clean', root },
        fakeExec(CWD),
      )) as { ok: boolean; removed: string[]; absent: string[] };

      expect(result.ok).toBe(true);
      expect(result.removed).toEqual([]);
      expect(result.absent).toEqual(['.vitepress/dist', '.vitepress/cache']);
    });

    it('clean 拒绝绝对路径目标', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute(
          { action: 'clean', root, target: 'E:\\other\\dist' },
          fakeExec(CWD),
        ),
      ).rejects.toThrow(/越界|must be one of/);
      // 越界目标一个字节都不许删。
      await expect(
        stat(join(root, 'docs', '.vitepress', 'dist')),
      ).resolves.toBeTruthy();
    });

    it('clean 拒绝 .. 越界目标', async () => {
      const configDir = await makeConfigDir();
      const root = await makeProjectRoot();
      await registerProject(configDir, WS, root);
      const tool = buildTool(
        fakeCtx(fakeWorkspaces([{ id: WS, path: CWD }])),
        fakeManager().manager,
        configDir,
      );

      await expect(
        tool.execute(
          { action: 'clean', root, target: '../dist' },
          fakeExec(CWD),
        ),
      ).rejects.toThrow(/越界|must be one of/);
      await expect(
        stat(join(root, 'docs', '.vitepress', 'dist')),
      ).resolves.toBeTruthy();
    });
  });
});
