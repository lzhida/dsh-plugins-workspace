/**
 * 一次性构建进程层的契约测试。
 *
 * **默认不 spawn 真实进程**：spawn / killTree / 时钟全部注入假实现，超时、
 * abort、依赖缺失这些分支都能被确定性地触发。唯一例外是「真实 spawn 冒烟」
 * 用例：走真实 child_process.spawn + `node -e`，验证注入面之外的真实进程路径。
 */
import { EventEmitter } from 'node:events';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildBuildArgs,
  createBuildManager,
  DEFAULT_BUILD_TIMEOUT_MS,
  KILL_GRACE_MS,
  type BuildManagerDeps,
} from './build-process.ts';

/** 假子进程：可手动触发 stdout / stderr / close / error。 */
function fakeChild(pid = 4242) {
  const child = new EventEmitter() as EventEmitter & {
    pid: number | undefined;
    exitCode: number | null;
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: (signal?: string) => boolean;
  };
  child.pid = pid;
  child.exitCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn(() => true);
  return child;
}

/** 收集 spawn 调用的假 spawn。 */
function recordingSpawn(child: ReturnType<typeof fakeChild>) {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  const impl = ((command: string, args: readonly string[]) => {
    calls.push({ command, args });
    return child;
  }) as unknown as BuildManagerDeps['spawn'];
  return { calls, impl };
}

/** 记录被杀过的子进程。 */
function recordingKillTree() {
  const killed: number[] = [];
  const impl = async (child: { pid?: number }): Promise<void> => {
    killed.push(child.pid ?? -1);
  };
  return { killed, impl };
}

const ROOT = 'E:\\repo\\site';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('dsh-vitepress', () => {
  describe('buildBuildArgs', () => {
    it('只做一次性构建，绝不带 --watch', () => {
      expect(buildBuildArgs('docs')).toEqual(['build', 'docs']);
      expect(buildBuildArgs('docs')).not.toContain('--watch');
    });

    it('docsRoot 为 . 时原样传递', () => {
      expect(buildBuildArgs('.')).toEqual(['build', '.']);
    });
  });

  describe('DEFAULT_BUILD_TIMEOUT_MS', () => {
    it('默认 5 分钟', () => {
      expect(DEFAULT_BUILD_TIMEOUT_MS).toBe(5 * 60_000);
    });
  });

  describe('createBuildManager', () => {
    it('构建成功时 ok 为 true、退出码为 0', async () => {
      const child = fakeChild();
      const { calls, impl } = recordingSpawn(child);
      const manager = createBuildManager({
        spawn: impl,
        killTree: async () => {},
        now: () => 0,
        resolveEntry: () => ({
          command: 'vitepress',
          leadingArgs: [],
          local: true,
        }),
      });

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
      });
      child.emit('close', 0);
      const result = await promise;

      expect(result.ok).toBe(true);
      expect(result.exitCode).toBe(0);
      expect(result.dependencyMissing).toBe(false);
      expect(calls[0]?.args).toEqual(['build', 'docs']);
    });

    it('本地入口会带上 node 与 bin 路径', async () => {
      const child = fakeChild();
      const { calls, impl } = recordingSpawn(child);
      const manager = createBuildManager({
        spawn: impl,
        killTree: async () => {},
        resolveEntry: () => ({
          command: 'node',
          leadingArgs: ['C:\\repo\\node_modules\\vitepress\\bin\\vitepress.js'],
          local: true,
        }),
      });

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
      });
      child.emit('close', 0);
      await promise;

      expect(calls[0]?.args).toEqual([
        'C:\\repo\\node_modules\\vitepress\\bin\\vitepress.js',
        'build',
        'docs',
      ]);
    });

    it('构建失败时 ok 为 false 并带回退出码与 stderr 摘要', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createBuildManager({
        spawn: impl,
        killTree: async () => {},
        resolveEntry: () => ({
          command: 'vitepress',
          leadingArgs: [],
          local: true,
        }),
      });

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
      });
      child.stderr.emit('data', 'error: something broke');
      child.emit('close', 1);
      const result = await promise;

      expect(result.ok).toBe(false);
      expect(result.exitCode).toBe(1);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.stderrTail).toContain('something broke');
    });

    it('解析 stdout 里的 dead link 与 warning', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createBuildManager({
        spawn: impl,
        killTree: async () => {},
        resolveEntry: () => ({
          command: 'vitepress',
          leadingArgs: [],
          local: true,
        }),
      });

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
      });
      child.stdout.emit(
        'data',
        'Dead links found:\n  - guide/a.md -> /guide/b\n(!) watch out',
      );
      child.emit('close', 0);
      const result = await promise;

      expect(result.deadLinks.some((d) => d.includes('guide/a.md'))).toBe(true);
      expect(result.warnings.some((w) => w.includes('watch out'))).toBe(true);
    });

    it('超时后杀掉整个进程树并标记 timedOut', async () => {
      vi.useFakeTimers();
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const { killed, impl: killTree } = recordingKillTree();
      const manager = createBuildManager({
        spawn: impl,
        killTree,
        resolveEntry: () => ({
          command: 'vitepress',
          leadingArgs: [],
          local: true,
        }),
      });

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
        timeoutMs: 1000,
      });
      await vi.advanceTimersByTimeAsync(1500);
      // 杀树后要推进过宽限期兜底 settle（假 child 永远不会触发 close）。
      await vi.advanceTimersByTimeAsync(KILL_GRACE_MS + 100);
      const result = await promise;

      expect(result.ok).toBe(false);
      expect(result.timedOut).toBe(true);
      expect(result.reason).toContain('超时');
      expect(killed).toContain(child.pid);
    });

    it('超时杀树后 close 先到则立即按超时收口，不等宽限期', async () => {
      vi.useFakeTimers();
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const { killed, impl: killTree } = recordingKillTree();
      const manager = createBuildManager({
        spawn: impl,
        killTree,
        resolveEntry: () => ({
          command: 'vitepress',
          leadingArgs: [],
          local: true,
        }),
      });

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
        timeoutMs: 1000,
      });
      await vi.advanceTimersByTimeAsync(1000);
      child.emit('close', null);
      const result = await promise;

      expect(result.timedOut).toBe(true);
      expect(result.exitCode).toBeNull();
      expect(killed).toContain(child.pid);
    });

    it('真实 spawn 冒烟：node -e 立即退出，走通注入面之外的真实进程路径', async () => {
      const manager = createBuildManager({
        resolveEntry: () => ({
          command: process.execPath,
          leadingArgs: ['-e', 'process.exit(0)'],
          local: true,
        }),
      });

      const result = await manager.run({
        root: process.cwd(),
        docsRoot: 'docs',
        outDir: join(process.cwd(), 'docs', '.vitepress', 'dist'),
      });

      expect(result.ok).toBe(true);
      expect(result.exitCode).toBe(0);
      expect(result.dependencyMissing).toBe(false);
    });

    it('收到 abort 信号时取消构建并杀掉进程树', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const { killed, impl: killTree } = recordingKillTree();
      const manager = createBuildManager({
        spawn: impl,
        killTree,
        resolveEntry: () => ({
          command: 'vitepress',
          leadingArgs: [],
          local: true,
        }),
      });
      const controller = new AbortController();

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
        signal: controller.signal,
      });
      controller.abort();
      const result = await promise;

      expect(result.ok).toBe(false);
      expect(result.aborted).toBe(true);
      expect(result.reason).toContain('取消');
      expect(killed).toContain(child.pid);
    });

    it('vitepress 没装时明确报告依赖缺失与安装命令', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createBuildManager({
        spawn: impl,
        killTree: async () => {},
        resolveEntry: () => ({
          command: 'vitepress',
          leadingArgs: [],
          local: false,
        }),
      });

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
      });
      const error = Object.assign(new Error('spawn vitepress ENOENT'), {
        code: 'ENOENT',
      });
      child.emit('error', error);
      const result = await promise;

      expect(result.ok).toBe(false);
      expect(result.dependencyMissing).toBe(true);
      expect(result.errors[0]).toContain('pnpm add -D vitepress');
    });

    it('本地入口的 spawn 失败不算依赖缺失', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createBuildManager({
        spawn: impl,
        killTree: async () => {},
        resolveEntry: () => ({
          command: 'node',
          leadingArgs: ['x.js'],
          local: true,
        }),
      });

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
      });
      child.emit(
        'error',
        Object.assign(new Error('EACCES'), { code: 'EACCES' }),
      );
      const result = await promise;

      expect(result.dependencyMissing).toBe(false);
      expect(result.errors[0]).toContain('无法启动 vitepress');
    });

    it('spawn 同步抛错时也不静默成功', async () => {
      const impl = (() => {
        throw new Error('boom');
      }) as unknown as BuildManagerDeps['spawn'];
      const manager = createBuildManager({
        spawn: impl,
        killTree: async () => {},
        resolveEntry: () => ({
          command: 'vitepress',
          leadingArgs: [],
          local: true,
        }),
      });

      const result = await manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
      });

      expect(result.ok).toBe(false);
      expect(result.errors[0]).toContain('无法启动 vitepress');
    });

    it('没有退出码的进程不算成功', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createBuildManager({
        spawn: impl,
        killTree: async () => {},
        resolveEntry: () => ({
          command: 'vitepress',
          leadingArgs: [],
          local: true,
        }),
      });

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
      });
      child.emit('close', null);
      const result = await promise;

      expect(result.ok).toBe(false);
      expect(result.reason).toContain('异常终止');
    });

    it('stopAll 会杀掉所有还在跑的构建进程', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const { killed, impl: killTree } = recordingKillTree();
      const manager = createBuildManager({
        spawn: impl,
        killTree,
        resolveEntry: () => ({
          command: 'vitepress',
          leadingArgs: [],
          local: true,
        }),
      });

      const promise = manager.run({
        root: ROOT,
        docsRoot: 'docs',
        outDir: `${ROOT}\\docs\\.vitepress\\dist`,
      });
      await manager.stopAll();
      child.emit('close', 0);
      await promise;

      expect(killed).toContain(child.pid);
    });
  });
});
