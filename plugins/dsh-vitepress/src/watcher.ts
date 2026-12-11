/**
 * 配置面监听：只有 VitePress **配置改动**才需要在线验证。
 *
 * ## 为什么只监听配置面（用户裁定三）
 *
 * 静态文档站点的 md 文件更新本身就是文档内容更新——写完文件就生效，不需要
 * 任何进程。只有 `.vitepress/config.*` 与 theme 改动才可能改变站点行为（插件、
 * 路由、主题、构建配置），这时才值得起一个 `vitepress dev` 在线看一眼。因此：
 *
 * - 监听对象严格限定为配置面：`.vitepress/config.{mts,ts,js,mjs}` 与
 *   `.vitepress/theme/` 的**浅层**条目；
 * - md 变化**明确忽略**，不提示、不拉进程（有单测钉住这条断言）；
 * - `package.json` 变化同样忽略（依赖变更由用户自己决定是否重装）。
 *
 * ## 双路径与降级
 *
 * 优先用宿主 `ctx.fs.watch`（provider 不支持即抛错，必须 try/catch 降级）；
 * 降级为轮询：`setTimeout` 自续期 + `handle.unref?.()`，间隔 800ms。轮询范式
 * 对齐 `plugins/dsh-kanban-mode/src/harvest/watcher.ts` 的既有实现（该文件
 * `DEFAULT_WATCH_INTERVAL_MS` 与 `unref` 封装分别在常量区与 `scheduleTimer`，
 * 不是单一连号行；这里照抄的是**语义**：单次定时器自续期 + 不阻止进程退出，
 * 而不是某几行的字面复制）。本仓没有 chokidar（`allowBuilds` 无此包），
 * **禁止引入新依赖**。
 *
 * 只监听浅层（`.vitepress` 与 `theme` 各一层）既满足配置面覆盖，又避免大仓
 * 全量递归——这是 [1] 要求的两条设计约束之一。另一条是防抖：短时间内多次
 * 变更只提示一次（缺省 300ms）。
 *
 * ## 生命周期
 *
 * `start` / `stop` 均幂等；`stop` 返回 Promise 由 cordis await，确保定时器与
 * watcher 在插件卸载时全部收干净。
 *
 * @module dsh-vitepress/watcher
 */
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { CONFIG_EXTENSIONS } from './detect.ts';

/** 配置面目录名（相对 docsRoot）。 */
export const CONFIG_SURFACE_DIR = '.vitepress';

/** 主题目录名（相对 `.vitepress`）。 */
export const THEME_DIR_NAME = 'theme';

/** 配置文件名前缀（`config.mts` 等）。 */
export const CONFIG_FILE_PREFIX = 'config.';

/** 变更防抖窗口（毫秒）：连写多个文件只提示一次。 */
export const DEFAULT_DEBOUNCE_MS = 300;

/** 轮询间隔（毫秒）：照抄 dsh-kanban-mode watcher 的 800ms 缺省。 */
export const DEFAULT_POLL_INTERVAL_MS = 800;

/** 配置面变更时给出的提示文案（契约文案，测试断言同一份常量）。 */
export const CONFIG_CHANGED_NOTICE =
  '配置已改动，建议 vitepress_serve 在线验证';

/**
 * 算出某个项目**实际要 watch 的目录**（绝对路径）。
 *
 * ## 为什么不是 watch docsRoot
 *
 * 宿主 `dsh-fs-local` 的目录 watch 固定 `depth: 0`（`lib/index.js:764-770`：
 * `watch(root, { ignoreInitial: true, depth: 0, ... })`），只上报**直接子项**。
 * 把 docsRoot 交给它，`.vitepress/config.ts` 是第二层，**一个事件都不会有**
 * （chokidar 5.0.0 实测：改 `docs/.vitepress/config.ts` → `EVENTS: []`）。
 * 而 fsWatch 一旦「成功」，轮询降级就不会发生——功能会静默全失效。
 *
 * 正确做法是直接 watch 那两层：`<docsRoot>/.vitepress`（拿到 config.* 的
 * 变化）与 `<docsRoot>/.vitepress/theme`（拿到主题文件的变化）。两者都在
 * depth 0 覆盖范围内。
 *
 * @param root 项目根。
 * @param docsRoot 文档目录（相对 root）。
 * @returns 需要 watch 的目录绝对路径列表。
 */
export function configWatchDirs(root: string, docsRoot: string): string[] {
  const surface = join(root, docsRoot, CONFIG_SURFACE_DIR);
  return [surface, join(surface, THEME_DIR_NAME)];
}

/**
 * 判定一个相对 docsRoot 的路径是否属于「配置面」。
 *
 * 配置面 = `.vitepress/config.{mts,ts,js,mjs}`（第二段）或
 * `.vitepress/theme/<浅层条目>`（第三段）。更深的路径与 md 一律不算。
 *
 * @param relativePath 相对 docsRoot 的路径（反斜杠会被归一为正斜杠）。
 * @returns 属于配置面返回 true。
 */
export function isConfigSurfacePath(relativePath: string): boolean {
  const normalized = relativePath
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
  const segments = normalized
    .split('/')
    .filter((segment) => segment.length > 0);
  if (segments.length < 2) return false;
  if (segments[0] !== CONFIG_SURFACE_DIR) return false;

  if (segments.length === 2) {
    const name = segments[1] ?? '';
    if (!name.startsWith(CONFIG_FILE_PREFIX)) return false;
    const extension = name.slice(CONFIG_FILE_PREFIX.length);
    return (CONFIG_EXTENSIONS as readonly string[]).includes(extension);
  }

  if (segments.length === 3) {
    if (segments[1] !== THEME_DIR_NAME) return false;
    // theme 下的 md 仍是文档内容：需求要求「md 变化明确忽略」，不因目录而例外。
    return !isMarkdownPath(segments[2] ?? '');
  }

  // 更深层级不监听（浅层约束，防大仓递归）。
  return false;
}

/** 判定是否为 markdown 文件（大小写不敏感）。 */
function isMarkdownPath(name: string): boolean {
  return /\.(?:md|markdown)$/i.test(name);
}

/** 一个被监听的项目（docsRoot 相对 root）。 */
export interface ConfigWatchTarget {
  /** 项目根绝对路径。 */
  root: string;
  /** 文档目录（相对 root）。 */
  docsRoot: string;
}

/** 配置面快照：相对 docsRoot 的路径 → mtime 毫秒。 */
export type ConfigSurfaceSnapshot = ReadonlyMap<string, number>;

/** 监听器可注入依赖（测试用）。 */
export interface ConfigSurfaceWatcherDeps {
  /** 防抖窗口毫秒。 */
  debounceMs?: number;
  /** 轮询间隔毫秒。 */
  pollIntervalMs?: number;
  /** 提示出口（缺省 console.warn；宿主里传 logger）。 */
  notice?: (
    message: string,
    detail: { root: string; changed: string[] },
  ) => void;
  /** 采集快照（缺省走真实 fs 浅层扫描）。 */
  collect?: (docsDir: string) => Promise<ConfigSurfaceSnapshot>;
  /**
   * 优先路径：宿主 `ctx.fs.watch` 的薄封装。抛错即降级为轮询。
   * 返回关闭函数。
   */
  fsWatch?: (
    docsDir: string,
    changed: () => void,
    signal: AbortSignal,
  ) => Promise<() => Promise<void>>;
  /** 定时器注入（测试用 fake timer）。 */
  setTimer?: (fn: () => void, delayMs: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** 监听器对外面。 */
export interface ConfigSurfaceWatcher {
  /**
   * 开始监听给定项目（幂等：已启动时直接返回 false）。
   *
   * @param targets 项目列表。
   * @returns 本次是否真正启动了监听。
   */
  start(targets: readonly ConfigWatchTarget[]): Promise<boolean>;
  /** 停止监听并等待全部句柄释放（幂等）。 */
  stop(): Promise<void>;
  /** 当前是否在监听。 */
  readonly active: boolean;
  /** 当前监听的项目数。 */
  readonly targetCount: number;
}

/**
 * 采集一个 docsRoot 的配置面快照（浅层扫描）。
 *
 * 只读 `.vitepress` 一层与 `.vitepress/theme` 一层：既能覆盖配置面，又不会
 * 递归进大仓。缺失目录返回空快照（项目还没建 `.vitepress` 是常态）。
 *
 * @param docsDir 文档目录绝对路径。
 * @returns 配置面快照。
 */
export async function collectConfigSurface(
  docsDir: string,
): Promise<ConfigSurfaceSnapshot> {
  const surfaceDir = join(docsDir, CONFIG_SURFACE_DIR);
  const snapshot = new Map<string, number>();

  const readEntries = async (
    dir: string,
  ): Promise<Array<{ name: string; isDirectory: boolean }>> => {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
      }));
    } catch {
      return [];
    }
  };

  const mtimeOf = async (path: string): Promise<number | undefined> => {
    try {
      const info = await stat(path);
      return info.mtimeMs;
    } catch {
      return undefined;
    }
  };

  for (const entry of await readEntries(surfaceDir)) {
    const relative = `${CONFIG_SURFACE_DIR}/${entry.name}`;
    if (entry.isDirectory) {
      if (entry.name !== THEME_DIR_NAME) continue;
      const themeDir = join(surfaceDir, entry.name);
      for (const themeEntry of await readEntries(themeDir)) {
        // theme 浅层条目全是主题资产（index.ts / custom.css / 组件）；
        // 子目录属于「更深层级」，浅层约束下不递归进去。
        if (themeEntry.isDirectory) continue;
        const themeRelative = `${relative}/${themeEntry.name}`;
        if (!isConfigSurfacePath(themeRelative)) continue;
        const mtime = await mtimeOf(join(themeDir, themeEntry.name));
        if (mtime !== undefined) snapshot.set(themeRelative, mtime);
      }
      continue;
    }
    if (!isConfigSurfacePath(relative)) continue;
    const mtime = await mtimeOf(join(surfaceDir, entry.name));
    if (mtime !== undefined) snapshot.set(relative, mtime);
  }

  return snapshot;
}

/**
 * 比较两份快照，返回发生变化的路径（新增 / 删除 / mtime 变动）。
 *
 * @param previous 旧快照。
 * @param next 新快照。
 * @returns 变化路径数组（升序，便于断言）。
 */
export function diffSnapshots(
  previous: ConfigSurfaceSnapshot,
  next: ConfigSurfaceSnapshot,
): string[] {
  const changed = new Set<string>();
  for (const [path, mtime] of next) {
    if (previous.get(path) !== mtime) changed.add(path);
  }
  for (const path of previous.keys()) {
    if (!next.has(path)) changed.add(path);
  }
  return [...changed].sort();
}

/**
 * 创建配置面监听器。
 *
 * @param deps 可注入依赖。
 * @returns 监听器。
 */
export function createConfigSurfaceWatcher(
  deps: ConfigSurfaceWatcherDeps = {},
): ConfigSurfaceWatcher {
  const debounceMs = deps.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const notice =
    deps.notice ??
    ((message: string, detail: { root: string; changed: string[] }) => {
      console.warn(
        `[dsh-vitepress] ${message}（${detail.root}: ${detail.changed.join(', ')}）`,
      );
    });
  const collect = deps.collect ?? collectConfigSurface;
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, delayMs: number) =>
      setTimeout(fn, delayMs) as unknown as ReturnType<typeof setTimeout>);
  const clearTimer =
    deps.clearTimer ??
    ((handle: unknown) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>));

  let running = false;
  let targets: ConfigWatchTarget[] = [];
  let snapshots = new Map<string, ConfigSurfaceSnapshot>();
  let pending = new Map<string, Set<string>>();
  let debounceHandle: unknown;
  let pollHandle: unknown;
  // AbortController 一旦 abort 就不能复用——stop 后重新 start 必须换新的。
  let abort = new AbortController();
  const closers: Array<() => Promise<void>> = [];

  const flush = (): void => {
    debounceHandle = undefined;
    const batch = pending;
    pending = new Map();
    for (const [root, changed] of batch) {
      if (changed.size === 0) continue;
      notice(CONFIG_CHANGED_NOTICE, { root, changed: [...changed].sort() });
    }
  };

  const schedule = (root: string, changed: string[]): void => {
    const bucket = pending.get(root) ?? new Set<string>();
    for (const path of changed) bucket.add(path);
    pending.set(root, bucket);
    if (debounceHandle !== undefined) clearTimer(debounceHandle);
    debounceHandle = setTimer(flush, debounceMs);
  };

  const scanOnce = async (): Promise<void> => {
    for (const target of targets) {
      const docsDir = join(target.root, target.docsRoot);
      let next: ConfigSurfaceSnapshot;
      try {
        next = await collect(docsDir);
      } catch {
        continue;
      }
      const previous = snapshots.get(target.root) ?? new Map<string, number>();
      const changed = diffSnapshots(previous, next);
      snapshots.set(target.root, next);
      if (changed.length > 0) schedule(target.root, changed);
    }
  };

  const loop = (): void => {
    void scanOnce().finally(() => {
      if (!running) return;
      pollHandle = setTimer(loop, pollIntervalMs);
      if (
        pollHandle !== undefined &&
        typeof (pollHandle as { unref?: () => void }).unref === 'function'
      ) {
        (pollHandle as { unref: () => void }).unref();
      }
    });
  };

  return {
    get active() {
      return running;
    },
    get targetCount() {
      return targets.length;
    },
    async start(nextTargets) {
      if (running) return false;
      running = true;
      targets = [...nextTargets];
      snapshots = new Map();
      // stop 后重新 start：换一个未 abort 的 controller 给新的 watch 用。
      if (abort.signal.aborted) abort = new AbortController();
      // 记住本次启动的 controller：中途被 stop 换掉/abort 时据此判定取消。
      const session = abort;

      // 先取一次基线，避免「启动瞬间把已有文件当成变更」。
      for (const target of targets) {
        try {
          snapshots.set(
            target.root,
            await collect(join(target.root, target.docsRoot)),
          );
        } catch {
          snapshots.set(target.root, new Map());
        }
        // 每个 await 之后都要重新确认自己仍被需要：stop() 可能已经跑过，
        // 此时继续 start 会留下一个没人 stop 的监听器。
        if (!running || session.signal.aborted) return false;
      }

      // 优先路径：宿主 ctx.fs.watch。provider 不支持会抛错 → 降级轮询。
      if (deps.fsWatch !== undefined) {
        // ⚠️ watch 的是 `.vitepress` 与 `.vitepress/theme` 两层，不是 docsRoot：
        // 宿主 fs-local 固定 depth:0，watch docsRoot 看不到第二层的 config.*。
        // 见 configWatchDirs 的注释与实测。
        for (const target of targets) {
          for (const dir of configWatchDirs(target.root, target.docsRoot)) {
            try {
              const close = await deps.fsWatch(
                dir,
                () => {
                  void scanOnce();
                },
                session.signal,
              );
              closers.push(close);
            } catch {
              if (!running || session.signal.aborted) {
                // 是 stop 导致的取消，不是 provider 不支持：不要再降级起轮询。
                for (const registered of closers.splice(0, closers.length)) {
                  try {
                    await registered();
                  } catch {
                    // 关闭失败不该阻断卸载。
                  }
                }
                return false;
              }
              // 任一目录的 watch 失败即整体降级：混用两条路径会让「哪些项目
              // 在监听」变得不可预测，也更容易漏事件。
              for (const registered of closers.splice(0, closers.length)) {
                try {
                  await registered();
                } catch {
                  // 关闭失败不该阻断降级。
                }
              }
              loop();
              return true;
            }
          }
        }
        // 成功路径也必须复核：stop() 可能落在最后一次 await 挂起期间，此时
        // closers 里躺着活句柄，而 stop() 已经早退过了，再没人关它。
        if (!running || session.signal.aborted) {
          for (const registered of closers.splice(0, closers.length)) {
            try {
              await registered();
            } catch {
              // 关闭失败不该阻断卸载。
            }
          }
          return false;
        }
        return true;
      }

      // 未注入 fsWatch：直接走轮询链（setTimeout 自续期 + unref）。
      loop();
      return true;
    },
    async stop() {
      if (!running) return;
      running = false;
      targets = [];
      if (debounceHandle !== undefined) {
        clearTimer(debounceHandle);
        debounceHandle = undefined;
      }
      if (pollHandle !== undefined) {
        clearTimer(pollHandle);
        pollHandle = undefined;
      }
      abort.abort();
      pending = new Map();
      const pendingClosers = closers.splice(0, closers.length);
      for (const close of pendingClosers) {
        try {
          await close();
        } catch {
          // 关闭失败不该阻断卸载。
        }
      }
      snapshots = new Map();
    },
  };
}
