import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import {
  buildServeArgs,
  createServeManager,
  defaultIsPortFree,
  DEV_BASE_PORT,
  PORT_PROBE_ATTEMPTS,
  PREVIEW_BASE_PORT,
  PREVIEW_GRACE_MS,
  resolveVitepressEntry,
  type ServeManagerDeps,
} from './process.ts';

/** 假子进程：可手动触发 stdout 与 exit。 */
function fakeChild(pid = 1234) {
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
  const calls: Array<{
    command: string;
    args: readonly string[];
    options: unknown;
  }> = [];
  const impl = ((
    command: string,
    args: readonly string[],
    options: unknown,
  ) => {
    calls.push({ command, args, options });
    return child;
  }) as unknown as ServeManagerDeps['spawn'];
  return { calls, impl };
}

describe('dsh-vitepress', () => {
  describe('buildServeArgs', () => {
    it('dev 模式起 vitepress dev（HMR）', () => {
      expect(buildServeArgs('dev', 'docs', 5173)).toEqual([
        'dev',
        'docs',
        '--port',
        '5173',
        '--strictPort',
      ]);
    });

    it('preview 模式起 vitepress build --watch（静态重建）', () => {
      expect(buildServeArgs('preview', 'docs')).toEqual([
        'build',
        'docs',
        '--watch',
      ]);
    });

    it('docsRoot 为 . 时原样传递', () => {
      expect(buildServeArgs('dev', '.', 5173)).toEqual([
        'dev',
        '.',
        '--port',
        '5173',
        '--strictPort',
      ]);
    });

    it('dev 带端口时追加 --strictPort（避免 Vite 自行顺延导致 url 失真）', () => {
      expect(buildServeArgs('dev', 'docs', 6000)).toEqual([
        'dev',
        'docs',
        '--port',
        '6000',
        '--strictPort',
      ]);
    });

    it('preview 不带端口参数（build --watch 不起服务）', () => {
      expect(buildServeArgs('preview', 'docs', 4173)).toEqual([
        'build',
        'docs',
        '--watch',
      ]);
    });
  });

  describe('resolveVitepressEntry', () => {
    it('优先用项目本地 node_modules 里的 vitepress JS 入口', () => {
      const entry = resolveVitepressEntry('E:\\site', () => true);
      expect(entry.local).toBe(true);
      // 用当前 node 解释器执行 JS 入口，绕开 Windows 上 .cmd 的 EINVAL 限制。
      expect(entry.command).toBe(process.execPath);
      expect(entry.leadingArgs[0]).toMatch(
        /node_modules[\\/]vitepress[\\/]bin[\\/]vitepress\.js$/,
      );
    });

    it('本地没装时回退到 PATH 上的裸命令名', () => {
      const entry = resolveVitepressEntry('E:\\site', () => false);
      expect(entry.local).toBe(false);
      expect(entry.command).toBe('vitepress');
      expect(entry.leadingArgs).toEqual([]);
    });
  });

  describe('defaultIsPortFree（双栈探测）', () => {
    it('端口被 ::1 占用时判为不可用（vitepress dev 默认只绑 ::1）', async () => {
      const { createServer } = await import('node:net');
      // 复刻实测现象：只绑 IPv6 回环。
      const blocker = createServer();
      const listening = await new Promise<boolean>((resolve) => {
        blocker.once('error', () => resolve(false));
        blocker.once('listening', () => resolve(true));
        blocker.listen(0, '::1');
      });
      if (!listening) {
        // 机器无 IPv6：这条契约无从验证，跳过。
        return;
      }
      const address = blocker.address();
      const port =
        typeof address === 'object' && address !== null ? address.port : 0;

      try {
        // 只探 127.0.0.1 会误判为空闲——这正是本用例要钉住的行为。
        await expect(defaultIsPortFree(port)).resolves.toBe(false);
      } finally {
        await new Promise<void>((resolve) => {
          blocker.close(() => resolve());
        });
      }
    });

    it('端口被 wildcard 占用时判为不可用（bind 会误判）', async () => {
      const { createServer } = await import('node:net');
      // 复刻 SO_REUSEADDR 语义：别人绑 0.0.0.0 时，bind 127.0.0.1 仍会成功。
      const blocker = createServer();
      const listening = await new Promise<boolean>((resolve) => {
        blocker.once('error', () => resolve(false));
        blocker.once('listening', () => resolve(true));
        blocker.listen(0, '0.0.0.0');
      });
      if (!listening) return;
      const address = blocker.address();
      const port =
        typeof address === 'object' && address !== null ? address.port : 0;

      try {
        // connect 探测能连上 → 占用；只靠 bind 会误判为 free。
        await expect(defaultIsPortFree(port)).resolves.toBe(false);
      } finally {
        await new Promise<void>((resolve) => {
          blocker.close(() => resolve());
        });
      }
    });

    it('端口确实空闲时判为可用', async () => {
      const { createServer } = await import('node:net');
      const probe = createServer();
      const port = await new Promise<number>((resolve) => {
        probe.listen(0, '127.0.0.1', () => {
          const address = probe.address();
          const chosen =
            typeof address === 'object' && address !== null ? address.port : 0;
          probe.close(() => resolve(chosen));
        });
      });

      await expect(defaultIsPortFree(port)).resolves.toBe(true);
    });
  });

  describe('createServeManager', () => {
    it('dev 模式按起始端口 5173 启动并带上端口参数', async () => {
      const child = fakeChild();
      const { calls, impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 50,
      });

      child.stdout.emit(
        'data',
        Buffer.from('  ➜  Local:   http://localhost:5173/\n'),
      );
      const handle = await manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'dev',
      });

      expect(handle.port).toBe(5173);
      expect(handle.url).toBe('http://localhost:5173/');
      expect(calls[0]?.args).toEqual([
        'dev',
        'docs',
        '--port',
        '5173',
        '--strictPort',
      ]);
      expect((calls[0]?.options as { windowsHide: boolean }).windowsHide).toBe(
        true,
      );
      await manager.stopAll();
    });

    it('preview 模式不等 30s 端口（只给短宽限）且不返回 url', async () => {
      vi.useFakeTimers();
      const child = fakeChild();
      const { calls, impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        // 若误用 startTimeoutMs，这里会等 30s；实际必须只等 PREVIEW_GRACE_MS。
        startTimeoutMs: 30_000,
      });

      const starting = manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'preview',
      });
      // 走完 PREVIEW_GRACE_MS 就返回，不等 30s。
      await vi.advanceTimersByTimeAsync(PREVIEW_GRACE_MS + 200);
      const handle = await starting;

      // build --watch 不起 HTTP 服务，不能给一个 404 的 url。
      expect(handle.url).toBeUndefined();
      expect(calls[0]?.args).toEqual(['build', 'docs', '--watch']);
      await manager.stopAll();
      vi.useRealTimers();
    });

    it('preview 模式不传端口参数且从 4173 起探测', async () => {
      vi.useFakeTimers();
      const child = fakeChild();
      const { calls, impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 50,
      });

      const starting = manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'preview',
      });
      await vi.advanceTimersByTimeAsync(PREVIEW_GRACE_MS + 200);
      const handle = await starting;

      expect(handle.port).toBe(PREVIEW_BASE_PORT);
      expect(calls[0]?.args).toEqual(['build', 'docs', '--watch']);
      await manager.stopAll();
      vi.useRealTimers();
    });

    it('起始端口被占用时顺延到下一个空闲端口', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async (port) => port !== DEV_BASE_PORT,
        startTimeoutMs: 50,
      });

      const handle = await manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'dev',
      });

      expect(handle.port).toBe(DEV_BASE_PORT + 1);
      await manager.stopAll();
    });

    it('连续端口全被占用时给出明确错误', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => false,
        startTimeoutMs: 50,
      });

      await expect(
        manager.start({ root: 'E:\\w', docsRoot: 'docs', mode: 'dev' }),
      ).rejects.toThrow(new RegExp(String(PORT_PROBE_ATTEMPTS)));
    });

    it('stdout 解析到的端口优先于探测值', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 200,
      });

      const starting = manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'dev',
      });
      // start() 先 await 端口分配再 spawn，等一拍确保 stdout 监听已挂上。
      await new Promise((resolve) => setTimeout(resolve, 10));
      child.stdout.emit(
        'data',
        Buffer.from('  ➜  Local:   http://localhost:6000/\n'),
      );
      const handle = await starting;

      expect(handle.port).toBe(6000);
      await manager.stopAll();
    });

    it('同 root 重复 start 返回同一句柄且不重复 spawn', async () => {
      const child = fakeChild();
      const { calls, impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 50,
      });

      const first = await manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'dev',
      });
      const second = await manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'dev',
      });

      expect(second.startedAt).toBe(first.startedAt);
      // Windows 下 taskkill 也算一次 spawn，这里只数 vitepress 启动。
      const launches = calls.filter(
        (call) => !call.command.includes('taskkill'),
      );
      expect(launches).toHaveLength(1);
      await manager.stopAll();
    });

    it('status 可按 root 过滤，缺省返回全部', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 50,
      });

      await manager.start({ root: 'E:\\a', docsRoot: 'docs', mode: 'dev' });
      await manager.start({ root: 'E:\\b', docsRoot: 'docs', mode: 'dev' });

      expect(manager.status()).toHaveLength(2);
      expect(manager.status('E:\\a')).toHaveLength(1);
      expect(manager.status('E:\\missing')).toHaveLength(0);
      await manager.stopAll();
    });

    it('stop 幂等：未运行返回 false', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 50,
      });

      expect(await manager.stop('E:\\nope')).toBe(false);
    });

    it('子进程退出后自动从运行表移除', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 50,
      });

      await manager.start({ root: 'E:\\w', docsRoot: 'docs', mode: 'dev' });
      expect(manager.status()).toHaveLength(1);
      child.exitCode = 0;
      child.emit('exit', 0);
      expect(manager.status()).toHaveLength(0);
    });

    it('stopAll 清空运行表（卸载时不留句柄）', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 50,
      });

      await manager.start({ root: 'E:\\a', docsRoot: 'docs', mode: 'dev' });
      await manager.start({ root: 'E:\\b', docsRoot: 'docs', mode: 'dev' });
      await manager.stopAll();

      expect(manager.status()).toHaveLength(0);
    });

    it('启动即退出时报错并带上 stderr 尾部（不登记死进程）', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 30,
      });

      const starting = manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'dev',
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      child.stderr.emit(
        'data',
        Buffer.from('Error: cannot find module vitepress\n'),
      );
      child.exitCode = 1;

      await expect(starting).rejects.toThrow(/启动即退出/);
      await expect(starting).rejects.toThrow(/cannot find module/);
      // 不能留下一个死 pid 让 status 永远显示在跑。
      expect(manager.status()).toHaveLength(0);
    });

    it('spawn 失败（ENOENT）转成明确的工具错误，不炸宿主进程', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 5_000,
      });

      const starting = manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'dev',
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      // 真实 Node 在没有 'error' 监听时会以未捕获异常杀掉整个进程；
      // 这里断言我们把它收敛成 reject 并给出安装提示。
      const enoent = Object.assign(new Error('spawn vitepress ENOENT'), {
        code: 'ENOENT',
      });
      child.emit('error', enoent);

      await expect(starting).rejects.toThrow(/无法启动 vitepress/);
      await expect(starting).rejects.toThrow(/pnpm add -D vitepress/);
      expect(manager.status()).toHaveLength(0);
    });

    it('同 root 并发 start 只 spawn 一次（启动占位）', async () => {
      const child = fakeChild();
      const { calls, impl } = recordingSpawn(child);
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 200,
      });

      // 两个调用在端口就绪前并发进入，必须复用同一个启动过程。
      const [first, second] = await Promise.all([
        manager.start({ root: 'E:\\w', docsRoot: 'docs', mode: 'dev' }),
        manager.start({ root: 'E:\\w', docsRoot: 'docs', mode: 'dev' }),
      ]);

      const launches = calls.filter(
        (call) => !call.command.includes('taskkill'),
      );
      expect(launches).toHaveLength(1);
      expect(second.startedAt).toBe(first.startedAt);
      await manager.stopAll();
    });

    it('启动未完成时 stop 会等它落定再杀（不留孤儿进程）', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const killed: number[] = [];
      const manager = createServeManager({
        killTree: async (target) => {
          killed.push(target.pid ?? -1);
        },
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 500,
      });

      const starting = manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'dev',
      });
      // 在端口就绪前就 stop：必须等到启动落定，再把这个进程杀掉。
      await new Promise((resolve) => setTimeout(resolve, 10));
      const stopped = manager.stop('E:\\w');

      child.stdout.emit(
        'data',
        Buffer.from('  ➜  Local:   http://localhost:5173/\n'),
      );
      await starting;

      await expect(stopped).resolves.toBe(true);
      expect(killed).toEqual([1234]);
      expect(manager.status()).toHaveLength(0);
    });

    it('stopAll 后迟到的 start 自行杀掉子进程（卸载不留孤儿）', async () => {
      const child = fakeChild();
      const { impl } = recordingSpawn(child);
      const killed: number[] = [];
      const manager = createServeManager({
        killTree: async (target) => {
          killed.push(target.pid ?? -1);
        },
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 500,
      });

      const starting = manager.start({
        root: 'E:\\w',
        docsRoot: 'docs',
        mode: 'dev',
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      // 卸载路径走的是 stopAll（不是 stop）：它立 disposed 旗后不再无限等。
      await manager.stopAll();

      // 迟到的 start 落定时必须自己把进程杀掉并报错，而不是登记进死表。
      await expect(starting).rejects.toThrow(/插件已卸载/);
      expect(killed).toEqual([1234]);
      expect(manager.status()).toHaveLength(0);
    });

    it('旧 child 的 exit 不会删掉新进程的登记', async () => {
      const oldChild = fakeChild(1111);
      const newChild = fakeChild(2222);
      let call = 0;
      const impl = (() => {
        call += 1;
        return call === 1 ? oldChild : newChild;
      }) as unknown as ServeManagerDeps['spawn'];
      const manager = createServeManager({
        killTree: async () => {},
        spawn: impl,
        isPortFree: async () => true,
        startTimeoutMs: 50,
      });

      await manager.start({ root: 'E:\\w', docsRoot: 'docs', mode: 'dev' });
      await manager.stop('E:\\w');
      await manager.start({ root: 'E:\\w', docsRoot: 'docs', mode: 'dev' });

      // 旧进程的 exit 迟到——不能把新进程从运行表里抹掉。
      oldChild.emit('exit', 0);
      expect(manager.status()).toHaveLength(1);
      expect(manager.status()[0]?.pid).toBe(2222);
      await manager.stopAll();
    });
  });
});
