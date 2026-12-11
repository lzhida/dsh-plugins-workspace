import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  collectConfigSurface,
  CONFIG_CHANGED_NOTICE,
  configWatchDirs,
  createConfigSurfaceWatcher,
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_POLL_INTERVAL_MS,
  diffSnapshots,
  isConfigSurfacePath,
  type ConfigSurfaceSnapshot,
} from './watcher.ts';

const temps: string[] = [];

/** 建一个临时 docs 目录。 */
async function makeDocs(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vitepress-watch-'));
  temps.push(dir);
  return dir;
}

/** 真实等待（这些用例不能用 fake timers：文件 mtime 走真实时钟）。 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 显式把文件 mtime 推到指定秒数，避免文件系统时间戳精度导致的假阴性。 */
async function touch(path: string, seconds: number): Promise<void> {
  await utimes(path, seconds, seconds);
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of temps.splice(0, temps.length)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('dsh-vitepress', () => {
  describe('isConfigSurfacePath', () => {
    it('识别 .vitepress 下的四种配置文件扩展名', () => {
      expect(isConfigSurfacePath('.vitepress/config.mts')).toBe(true);
      expect(isConfigSurfacePath('.vitepress/config.ts')).toBe(true);
      expect(isConfigSurfacePath('.vitepress/config.js')).toBe(true);
      expect(isConfigSurfacePath('.vitepress/config.mjs')).toBe(true);
    });

    it('识别 theme 目录浅层条目', () => {
      expect(isConfigSurfacePath('.vitepress/theme/index.ts')).toBe(true);
      expect(isConfigSurfacePath('.vitepress/theme/custom.css')).toBe(true);
    });

    it('忽略 md 文件（更新 md 就是更新文档内容，不需要在线验证）', () => {
      expect(isConfigSurfacePath('index.md')).toBe(false);
      expect(isConfigSurfacePath('guide/intro.md')).toBe(false);
      expect(isConfigSurfacePath('.vitepress/README.md')).toBe(false);
      // theme 下的 md 仍是文档内容，不因目录而例外。
      expect(isConfigSurfacePath('.vitepress/theme/notes.md')).toBe(false);
      expect(isConfigSurfacePath('.vitepress/theme/NOTES.MD')).toBe(false);
      expect(isConfigSurfacePath('.vitepress/theme/a.markdown')).toBe(false);
    });

    it('忽略 package.json 与 .vitepress 内的其他文件', () => {
      expect(isConfigSurfacePath('package.json')).toBe(false);
      expect(isConfigSurfacePath('.vitepress/cache/deps.json')).toBe(false);
      expect(isConfigSurfacePath('.vitepress/sidebar.json')).toBe(false);
    });

    it('忽略非配置名的 config 前缀变体与更深层级', () => {
      expect(isConfigSurfacePath('.vitepress/config.json')).toBe(false);
      expect(isConfigSurfacePath('.vitepress/config.tsx')).toBe(false);
      expect(isConfigSurfacePath('.vitepress/theme/sub/deep.ts')).toBe(false);
      expect(isConfigSurfacePath('.vitepress/config.mts.bak')).toBe(false);
    });

    it('反斜杠与 ./ 前缀被归一后同样识别', () => {
      expect(isConfigSurfacePath('.vitepress\\config.ts')).toBe(true);
      expect(isConfigSurfacePath('./.vitepress/config.ts')).toBe(true);
      expect(isConfigSurfacePath('/.vitepress/config.ts')).toBe(true);
    });
  });

  describe('collectConfigSurface', () => {
    it('采集配置面文件与 theme 浅层，忽略 md 与深层', async () => {
      const docs = await makeDocs();
      const surface = join(docs, '.vitepress');
      await mkdir(join(surface, 'theme', 'sub'), { recursive: true });
      await writeFile(join(surface, 'config.ts'), 'export default {}');
      await writeFile(join(surface, 'sidebar.json'), '{}');
      await writeFile(join(surface, 'theme', 'index.ts'), 'export default {}');
      await writeFile(join(surface, 'theme', 'sub', 'deep.ts'), '');
      await writeFile(join(docs, 'index.md'), '# hi');

      const snapshot = await collectConfigSurface(docs);

      expect([...snapshot.keys()].sort()).toEqual([
        '.vitepress/config.ts',
        '.vitepress/theme/index.ts',
      ]);
    });

    it('docs 目录不存在时返回空快照（项目还没建 .vitepress 是常态）', async () => {
      const docs = await makeDocs();
      const snapshot = await collectConfigSurface(docs);
      expect(snapshot.size).toBe(0);
    });
  });

  describe('diffSnapshots', () => {
    const snap = (entries: Record<string, number>): ConfigSurfaceSnapshot =>
      new Map(Object.entries(entries));

    it('识别新增、删除与 mtime 变动', () => {
      const previous = snap({ 'a.ts': 1, 'b.ts': 2 });
      const next = snap({ 'a.ts': 1, 'b.ts': 3, 'c.ts': 4 });
      expect(diffSnapshots(previous, next)).toEqual(['b.ts', 'c.ts']);
    });

    it('无变化时返回空数组', () => {
      const previous = snap({ 'a.ts': 1 });
      expect(diffSnapshots(previous, snap({ 'a.ts': 1 }))).toEqual([]);
    });
  });

  describe('createConfigSurfaceWatcher', () => {
    it('start 幂等：第二次返回 false 且不重复启动', async () => {
      const watcher = createConfigSurfaceWatcher({
        collect: async () => new Map(),
        fsWatch: async () => async () => {},
      });

      expect(await watcher.start([{ root: 'E:\\w', docsRoot: 'docs' }])).toBe(
        true,
      );
      expect(await watcher.start([{ root: 'E:\\w', docsRoot: 'docs' }])).toBe(
        false,
      );
      await watcher.stop();
    });

    it('stop 幂等且可安全重复调用', async () => {
      const watcher = createConfigSurfaceWatcher({
        collect: async () => new Map(),
        fsWatch: async () => async () => {},
      });
      await watcher.start([{ root: 'E:\\w', docsRoot: 'docs' }]);
      await watcher.stop();
      await expect(watcher.stop()).resolves.toBeUndefined();
      expect(watcher.active).toBe(false);
    });

    it('stop 会 await 关闭 fs.watch 句柄（每项目两层目录）', async () => {
      const closed: string[] = [];
      const watcher = createConfigSurfaceWatcher({
        collect: async () => new Map(),
        fsWatch: async (dir) => async () => {
          closed.push(dir);
        },
      });
      await watcher.start([{ root: 'E:\\w', docsRoot: 'docs' }]);
      await watcher.stop();
      // 必须 watch .vitepress 与 .vitepress/theme 两层——watch docsRoot 因
      // 宿主 fs-local 固定 depth:0 看不到第二层的 config.*（MF1）。
      expect(closed).toHaveLength(2);
      expect(closed).toEqual([
        join('E:\\w', 'docs', '.vitepress'),
        join('E:\\w', 'docs', '.vitepress', 'theme'),
      ]);
    });

    it('watch 的是配置面两层，不是 docsRoot', async () => {
      const dirs: string[] = [];
      const watcher = createConfigSurfaceWatcher({
        collect: async () => new Map(),
        fsWatch: async (dir) => {
          dirs.push(dir);
          return async () => {};
        },
      });

      await watcher.start([{ root: 'E:\\w', docsRoot: 'docs' }]);

      // 关键断言：不能把 docsRoot 本身交给 fs.watch。
      expect(dirs).not.toContain(join('E:\\w', 'docs'));
      expect(dirs).toEqual(configWatchDirs('E:\\w', 'docs'));
      await watcher.stop();
    });

    it('stop 后可重新 start（AbortController 不复用）', async () => {
      const signals: AbortSignal[] = [];
      const watcher = createConfigSurfaceWatcher({
        collect: async () => new Map(),
        fsWatch: async (_dir, _changed, signal) => {
          signals.push(signal);
          return async () => {};
        },
      });

      await watcher.start([{ root: 'E:\\w', docsRoot: 'docs' }]);
      await watcher.stop();
      // 两层目录都拿到同一个 signal，且 stop 后都被 abort。
      expect(signals).toHaveLength(2);
      expect(signals.every((signal) => signal.aborted)).toBe(true);

      const before = signals.length;
      expect(await watcher.start([{ root: 'E:\\w', docsRoot: 'docs' }])).toBe(
        true,
      );
      // 第二次必须拿到未 abort 的新 signal，否则宿主 watch 立刻被取消。
      const fresh = signals.slice(before);
      expect(fresh).toHaveLength(2);
      expect(fresh.every((signal) => !signal.aborted)).toBe(true);
      await watcher.stop();
    });

    it('任一 target 的 fs.watch 失败时整体降级为轮询', async () => {
      vi.useFakeTimers();
      const closed: string[] = [];
      const collected: string[] = [];
      const watcher = createConfigSurfaceWatcher({
        collect: async (dir) => {
          collected.push(dir);
          return new Map<string, number>();
        },
        pollIntervalMs: 100,
        fsWatch: async (dir) => {
          if (dir.includes('bad')) throw new Error('unsupported');
          return async () => {
            closed.push(dir);
          };
        },
      });

      await watcher.start([
        { root: 'E:\\good', docsRoot: 'docs' },
        { root: 'E:\\bad', docsRoot: 'docs' },
      ]);

      // good 的两层已成功注册，必须全部被关掉，不能与轮询并存。
      expect(closed).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(250);
      expect(collected.length).toBeGreaterThan(2);
      await watcher.stop();
    });

    it('ctx.fs.watch 抛错时降级为轮询（不抛给调用方）', async () => {
      vi.useFakeTimers();
      const collect = vi.fn(async () => new Map<string, number>());
      const watcher = createConfigSurfaceWatcher({
        collect,
        pollIntervalMs: 100,
        fsWatch: async () => {
          throw new Error('provider does not support watching');
        },
      });

      await expect(
        watcher.start([{ root: 'E:\\w', docsRoot: 'docs' }]),
      ).resolves.toBe(true);

      await vi.advanceTimersByTimeAsync(350);
      // 基线一次 + 轮询若干次。
      expect(collect.mock.calls.length).toBeGreaterThan(1);
      await watcher.stop();
    });

    it('配置面连续变更经防抖后合并为一次提示', async () => {
      // 用真实临时目录 + 真实快照 + 真实定时器：只有真的改文件才会被 diff 到。
      const docs = await makeDocs();
      const surface = join(docs, '.vitepress');
      await mkdir(surface, { recursive: true });
      const configPath = join(surface, 'config.ts');
      await writeFile(configPath, 'v1');
      await touch(configPath, 1_000);

      const notices: Array<{ changed: string[] }> = [];
      const watcher = createConfigSurfaceWatcher({
        pollIntervalMs: 40,
        // 防抖窗口开得比「三次写入的最坏耗时」宽裕得多：本测试用真实定时器，
        // 全量套件 186 个 worker 并发时单次 sleep 可能被拖到几百毫秒，
        // 窗口太窄就会让合法变更落进不同窗口、误报成多次提示。
        // 防抖是 trailing-edge 重置（watcher.ts 的 schedule），窗口只从
        // 「首次检测到变更」起算，因此放宽窗口不改变被测语义。
        debounceMs: 1500,
        // 强制走轮询：fsWatch 抛错即降级。
        fsWatch: async () => {
          throw new Error('unsupported');
        },
        notice: (_message, detail) => {
          notices.push({ changed: detail.changed });
        },
      });

      await watcher.start([{ root: docs, docsRoot: '.' }]);
      // 基线已取，此时无变更。
      await sleep(120);
      expect(notices).toHaveLength(0);

      // 连续改动配置面 + theme 改动，全部落在同一个防抖窗口内。
      await writeFile(configPath, 'v2');
      await touch(configPath, 2_000);
      await sleep(20);
      await writeFile(configPath, 'v3');
      await touch(configPath, 3_000);
      const themeDir = join(surface, 'theme');
      await mkdir(themeDir, { recursive: true });
      await writeFile(join(themeDir, 'index.ts'), 'theme');
      await sleep(20);
      await writeFile(configPath, 'v4');
      await touch(configPath, 4_000);

      // 防抖窗口过去后：只提示一次，且 changed 合并去重。
      // 用条件等待而不是固定 sleep：既能等够窗口，又能在窗口一过就断言。
      await vi.waitFor(
        () => {
          expect(notices).toHaveLength(1);
        },
        { timeout: 10_000, interval: 50 },
      );
      expect(notices[0]?.changed).toEqual([
        '.vitepress/config.ts',
        '.vitepress/theme/index.ts',
      ]);

      await watcher.stop();
    });

    it('只改 md 不触发任何提示（真实文件系统）', async () => {
      const docs = await makeDocs();
      const surface = join(docs, '.vitepress');
      await mkdir(surface, { recursive: true });
      const configPath = join(surface, 'config.ts');
      await writeFile(configPath, 'stable');
      await touch(configPath, 1_000);
      const mdPath = join(docs, 'index.md');
      await writeFile(mdPath, '# v1');
      await touch(mdPath, 1_000);

      const notices: string[] = [];
      const watcher = createConfigSurfaceWatcher({
        pollIntervalMs: 40,
        debounceMs: 80,
        fsWatch: async () => {
          throw new Error('unsupported');
        },
        notice: (message) => {
          notices.push(message);
        },
      });

      await watcher.start([{ root: docs, docsRoot: '.' }]);
      await sleep(120);
      expect(notices).toHaveLength(0);

      // 反复改 md：文档内容更新不需要在线验证，一次提示都不该有。
      for (let round = 2; round <= 5; round += 1) {
        await writeFile(mdPath, `# v${round}`);
        await touch(mdPath, 1_000 + round * 100);
        await sleep(120);
      }
      expect(notices).toHaveLength(0);

      // 对照：改配置面必须提示（证明监听本身是活的，不是整体失灵）。
      await writeFile(configPath, 'changed');
      await touch(configPath, 9_000);
      await sleep(400);
      expect(notices).toEqual([CONFIG_CHANGED_NOTICE]);

      await watcher.stop();
    });

    it('start 期间被 stop 取消时不再起监听（不留孤儿监听器）', async () => {
      let releaseCollect: (() => void) | undefined;
      const watcher = createConfigSurfaceWatcher({
        // 卡住基线采集，制造「start 还没完成」的窗口。
        collect: () =>
          new Promise((resolve) => {
            releaseCollect = () => resolve(new Map<string, number>());
          }),
        fsWatch: async () => async () => {},
      });

      const starting = watcher.start([{ root: 'E:\\w', docsRoot: 'docs' }]);
      // 等 start 进入 collect 的 await。
      await new Promise((resolve) => setTimeout(resolve, 10));
      await watcher.stop();

      releaseCollect?.();
      // 已被取消：start 必须返回 false，且 active 保持 false。
      await expect(starting).resolves.toBe(false);
      expect(watcher.active).toBe(false);
    });

    it('默认常量符合契约（防抖 300ms、轮询 800ms）', () => {
      expect(DEFAULT_DEBOUNCE_MS).toBe(300);
      expect(DEFAULT_POLL_INTERVAL_MS).toBe(800);
      expect(CONFIG_CHANGED_NOTICE).toBe(
        '配置已改动，建议 vitepress_serve 在线验证',
      );
    });
  });
});
