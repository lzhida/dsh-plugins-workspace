/**
 * 文档目录的 Markdown 变更监听（扩 3）。
 *
 * 刻意不复用 `src/watcher.ts`：那一份是给 VitePress 预览进程用的整目录监听，
 * 关心的是「站点要不要重建」；这里关心的是「知识索引要不要重编译」，只认
 * `.md` / `.markdown`，且必须能注入文件读接口以便测试。
 *
 * 实现走轮询而不是 `fs.watch`：跨平台行为一致（Windows 的 recursive watch 与
 * 大小写、临时文件、编辑器原子写都有坑），代价只是延迟一个轮询周期，而索引
 * 重编译本身也不是毫秒级需求。变更先攒进待办集合，去抖后一次性回调，避免
 * 编辑器保存时连发多次重编译。
 */
import { join, resolve, sep } from 'node:path';

import { createNodeKnowledgeFs } from './compiler.ts';
import type { KnowledgeFs } from './types.ts';

/** 去抖缺省 300ms：编辑器保存时的连写合并成一个批次。 */
const DEFAULT_DEBOUNCE_MS = 300;

/** 轮询缺省 2000ms：够快，又不至于让空闲机器一直读盘。 */
const DEFAULT_POLL_INTERVAL_MS = 2000;

/** 扫描深度上限，与编译器保持一致。 */
const DEFAULT_MAX_DEPTH = 6;

/** 只认 Markdown。 */
const MARKDOWN_PATTERN = /\.(md|markdown)$/i;

/** 与编译器一致的跳过目录；隐藏目录另按前缀排除。 */
const SKIPPED_DIRS = new Set([
  '.vitepress',
  'node_modules',
  'dist',
  'public',
  '.git',
]);

export interface MarkdownWatcherOptions {
  /** 被监听的文档根目录（绝对路径）。 */
  docsRoot: string;
  /** 去抖后的变更回调，参数是相对 `docsRoot` 的 POSIX 路径。 */
  onChange: (changedPaths: string[]) => void;
  /** 可注入文件读接口；缺省走真实文件系统。 */
  fs?: KnowledgeFs;
  /** 去抖窗口，缺省 300ms。 */
  debounceMs?: number;
  /** 轮询间隔，缺省 2000ms。 */
  pollIntervalMs?: number;
  /** 扫描深度上限，缺省 6。 */
  maxDepth?: number;
  /** 基线快照建立后的回调（每次 `start()` 后异步到达一次；测试用它对齐时序）。 */
  onReady?: () => void;
}

export interface MarkdownWatcher {
  /** 建立基线快照并开始轮询；重复调用是幂等的。 */
  start(): void;
  /** 停止轮询并清空待办；可再次 `start()`。 */
  stop(): void;
}

/** 判断 `candidate` 是否落在 `root` 之内（按路径段比较，避免 `docs2` 误判）。 */
function isInside(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  return candidate.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/**
 * 创建一个 Markdown 变更监听器。
 *
 * 首次 `start()` 只建立基线、不回调；之后的轮询把「新增 / 修改 / 删除」的
 * 相对路径攒进待办，去抖后一次交给 `onChange`。越界路径（`..`、绝对路径、
 * 指向根外的目录符号链接）一律不进回调。
 */
export function createMarkdownWatcher(
  options: MarkdownWatcherOptions,
): MarkdownWatcher {
  const fs = options.fs ?? createNodeKnowledgeFs();
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const root = resolve(options.docsRoot);

  let baseline: Map<string, number> | null = null;
  let pollTimer: NodeJS.Timeout | null = null;
  let debounceTimer: NodeJS.Timeout | null = null;
  let polling = false;
  let running = false;
  const pending = new Set<string>();

  async function walk(
    dir: string,
    prefix: string,
    depth: number,
    into: Map<string, number>,
  ): Promise<void> {
    if (depth > maxDepth) return;
    const entries = await fs.readDir(dir);
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const absolute = join(dir, entry.name);
      if (!isInside(root, absolute)) continue;
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        await walk(absolute, relative, depth + 1, into);
        continue;
      }
      if (!MARKDOWN_PATTERN.test(entry.name)) continue;
      const info = await fs.stat(absolute);
      if (info === null) continue;
      into.set(relative, info.mtimeMs);
    }
  }

  async function snapshot(): Promise<Map<string, number>> {
    const into = new Map<string, number>();
    await walk(root, '', 0, into);
    return into;
  }

  function flush(): void {
    debounceTimer = null;
    if (pending.size === 0) return;
    const changed = [...pending].sort();
    pending.clear();
    options.onChange(changed);
  }

  function schedule(): void {
    if (debounceTimer !== null) return;
    debounceTimer = setTimeout(flush, debounceMs);
    debounceTimer.unref?.();
  }

  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      const next = await snapshot();
      if (baseline === null) {
        baseline = next;
        options.onReady?.();
        return;
      }
      for (const [path, mtimeMs] of next) {
        if (baseline.get(path) !== mtimeMs) pending.add(path);
      }
      for (const path of baseline.keys()) {
        if (!next.has(path)) pending.add(path);
      }
      baseline = next;
      if (pending.size > 0) schedule();
    } finally {
      polling = false;
    }
  }

  function start(): void {
    if (running) return;
    running = true;
    void poll();
    pollTimer = setInterval(() => {
      void poll();
    }, pollIntervalMs);
    pollTimer.unref?.();
  }

  function stop(): void {
    running = false;
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    baseline = null;
    pending.clear();
  }

  return { start, stop };
}
