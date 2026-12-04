/**
 * 扩 3 的知识服务：把「编译 → 落单元 → 注入 / 导出 / 自动刷新」串成一条线。
 *
 * 开关语义（一律以**生效单元**的 `knowledge` 为准，三层合并后读取）：
 * - `knowledge.enabled === false`：`getIndex` / `refresh` / `renderInjection`
 *   零行为（返回 `null` / `''`），`exportLlms` 返回空结果，`start()` 不为该
 *   工作区建 watcher；
 * - `knowledge.exportEnabled` 是导出子开关，父级关闭时不生效；
 * - `renderInjection` 的预算取 `unit.knowledge.tokenBudget`（不是 inject.ts
 *   的缺省常量），空索引返回空串；
 * - `refresh` 遍历单元 `projects` 逐项目编译合并，路径空间相对**项目根**
 *   （如 `docs/guide/index.md`），同名条目后者覆盖；
 * - `exportLlms` 按项目独立导出（路径相对 docsRoot），写盘前用
 *   `resolveDocsPath` 校验目标在 docsRoot 内，已有 `llms.txt` /
 *   `llms-full.txt` 一律不覆盖（记入 `skipped`）；
 * - 索引只存导航信息，绝不落正文、用户事实或偏好。
 */
import { join } from 'node:path';

import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';

import {
  loadDefaults,
  listUnitDocuments,
  loadWorkspaceUnit,
  resolveConfigDir,
  resolveUnit,
  updateWorkspaceUnit,
  type VitePressProject,
} from '../store.ts';
import { compileKnowledgeIndex, createNodeKnowledgeFs } from './compiler.ts';
import { renderKnowledgeInjection } from './inject.ts';
import { buildLlmsFullTxt, buildLlmsTxt } from './llms.ts';
import { resolveDocsPath } from './reader.ts';
import { createMarkdownWatcher, type MarkdownWatcher } from './watcher.ts';
import type { KnowledgeEntry, KnowledgeFs, KnowledgeIndex } from './types.ts';

export interface KnowledgeServiceDeps {
  /** 插件配置目录（缺省 `$DSH_HOME/plugins/dsh-vitepress`）。 */
  configDir?: () => string;
  /** 告警出口（缺省 `console.warn`）。 */
  warn?: (message: string) => void;
  /** 可注入文件读接口（缺省真实文件系统）。 */
  fs?: KnowledgeFs;
  /** 时钟（测试可注入）。 */
  now?: () => Date;
  /** md watcher 去抖窗口（缺省 300ms）。 */
  debounceMs?: number;
  /** md watcher 轮询间隔（缺省 2000ms）。 */
  pollIntervalMs?: number;
}

export interface LlmsExportResult {
  /** 本次实际写出的文件绝对路径。 */
  written: string[];
  /** 目标已存在而未覆盖的文件绝对路径。 */
  skipped: string[];
}

export interface KnowledgeService {
  /** 读取生效索引；总闸关闭返回 `null`，已启用但尚未编译返回空索引。 */
  getIndex(workspaceId: string): Promise<KnowledgeIndex | null>;
  /** 重编译并落盘到工作区单元；总闸关闭返回 `null` 且不写盘。 */
  refresh(workspaceId: string): Promise<KnowledgeIndex | null>;
  /** 按项目导出 `llms.txt` / `llms-full.txt`；不覆盖已有文件。 */
  exportLlms(workspaceId: string): Promise<LlmsExportResult>;
  /** 渲染注入上下文；总闸关闭或空索引返回 `''`。 */
  renderInjection(workspaceId: string): Promise<string>;
  /** 为全部已启用知识桥接的工作区建立 md watcher。 */
  start(): Promise<void>;
  /** 停掉全部 watcher；可重复调用。 */
  stop(): Promise<void>;
}

/** 告警前缀，与 store.ts 的日志风格一致。 */
const LOG_PREFIX = '[dsh-vitepress]';

/** 把 `docsRoot`（相对项目根）归一成 POSIX 前缀；`.` 与空串归一成 ''。 */
function normalizeDocsPrefix(docsRoot: string): string {
  const posix = docsRoot.replaceAll('\\', '/');
  const trimmed = posix.replace(/^\.\//, '').replace(/\/+$/, '');
  return trimmed === '.' ? '' : trimmed;
}

/** 把 docsRoot 内的条目路径挂到项目根路径空间（`docs/guide/index.md`）。 */
function projectRelativePath(docsRoot: string, entryPath: string): string {
  const prefix = normalizeDocsPrefix(docsRoot);
  return prefix === '' ? entryPath : `${prefix}/${entryPath}`;
}

/** 按 path 升序排（与编译器产出顺序一致，合并后重新排序保证稳定）。 */
function sortByPath(entries: KnowledgeEntry[]): KnowledgeEntry[] {
  return [...entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}

/**
 * 创建知识服务。
 *
 * @param deps 可注入依赖；全部缺省时操作真实 `$DSH_HOME` 与文件系统。
 */
export function createKnowledgeService(
  deps: KnowledgeServiceDeps = {},
): KnowledgeService {
  const configDir = deps.configDir ?? (() => resolveConfigDir());
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const fs = deps.fs ?? createNodeKnowledgeFs();
  const now = deps.now ?? (() => new Date());
  const debounceMs = deps.debounceMs ?? 300;
  const pollIntervalMs = deps.pollIntervalMs ?? 2000;

  const watchers = new Map<string, MarkdownWatcher[]>();

  const emptyIndex = (): KnowledgeIndex => ({
    entries: [],
    scannedAt: now().toISOString(),
  });

  /** 逐项目编译合并；同名条目后者覆盖，路径空间相对项目根。 */
  async function compileProjects(
    projects: readonly VitePressProject[],
  ): Promise<KnowledgeIndex> {
    const merged = new Map<string, KnowledgeEntry>();
    for (const project of projects) {
      const docsRoot = join(project.root, project.docsRoot);
      const index = await compileKnowledgeIndex({
        docsRoot,
        fs,
        now: () => now().getTime(),
      });
      for (const entry of index.entries) {
        // 条目对象本身也要换成项目根路径空间：Map 键只影响覆盖，消费者读的是 entry.path。
        const path = projectRelativePath(project.docsRoot, entry.path);
        merged.set(path, { ...entry, path });
      }
    }
    return {
      entries: sortByPath([...merged.values()]),
      scannedAt: now().toISOString(),
    };
  }

  async function getIndex(workspaceId: string): Promise<KnowledgeIndex | null> {
    const unit = await loadWorkspaceUnit(configDir(), workspaceId, warn);
    if (!unit.knowledge.enabled) return null;
    return unit.knowledgeIndex ?? emptyIndex();
  }

  async function refresh(workspaceId: string): Promise<KnowledgeIndex | null> {
    const unit = await loadWorkspaceUnit(configDir(), workspaceId, warn);
    if (!unit.knowledge.enabled) return null;
    const index = await compileProjects(unit.projects);
    await updateWorkspaceUnit(
      configDir(),
      workspaceId,
      (document) => {
        document.knowledgeIndex = index;
      },
      now(),
      warn,
    );
    return index;
  }

  /** 写单个导出文件：先校验目标在 docsRoot 内，再拒绝覆盖已有文件。 */
  async function exportFile(
    docsRoot: string,
    fileName: string,
    content: string,
    written: string[],
    skipped: string[],
  ): Promise<void> {
    const target = resolveDocsPath(docsRoot, fileName);
    if (!target.ok) {
      skipped.push(join(docsRoot, fileName));
      return;
    }
    if ((await fs.stat(target.path)) !== null) {
      skipped.push(target.path);
      return;
    }
    await writeFileAtomic(target.path, content, { mode: 0o644 });
    written.push(target.path);
  }

  async function exportLlms(workspaceId: string): Promise<LlmsExportResult> {
    const written: string[] = [];
    const skipped: string[] = [];
    const unit = await loadWorkspaceUnit(configDir(), workspaceId, warn);
    if (!unit.knowledge.enabled) return { written, skipped };
    if (!unit.knowledge.exportEnabled) return { written, skipped };
    for (const project of unit.projects) {
      const docsRoot = join(project.root, project.docsRoot);
      const index = await compileKnowledgeIndex({
        docsRoot,
        fs,
        now: () => now().getTime(),
      });
      // 越界条目（不该出现，防御注入的 fs）不进导出；全空则不写空文件。
      const safeEntries = index.entries.filter(
        (entry) => resolveDocsPath(docsRoot, entry.path).ok,
      );
      if (safeEntries.length === 0) continue;
      // buildLlmsFullTxt 的 readPage 是同步回调，这里预读全部页面。
      const pages = new Map<string, string>();
      for (const entry of safeEntries) {
        const page = resolveDocsPath(docsRoot, entry.path);
        if (!page.ok) continue;
        try {
          pages.set(entry.path, await fs.readFile(page.path));
        } catch {
          pages.set(entry.path, '');
        }
      }
      const safeIndex: KnowledgeIndex = {
        entries: safeEntries,
        scannedAt: index.scannedAt,
      };
      const readPage = (path: string): string => pages.get(path) ?? '';
      await exportFile(
        docsRoot,
        'llms.txt',
        buildLlmsTxt(safeIndex),
        written,
        skipped,
      );
      await exportFile(
        docsRoot,
        'llms-full.txt',
        buildLlmsFullTxt(safeIndex, readPage),
        written,
        skipped,
      );
    }
    return { written, skipped };
  }

  async function renderInjection(workspaceId: string): Promise<string> {
    const unit = await loadWorkspaceUnit(configDir(), workspaceId, warn);
    if (!unit.knowledge.enabled) return '';
    const index = unit.knowledgeIndex ?? emptyIndex();
    return renderKnowledgeInjection(index, unit.knowledge.tokenBudget);
  }

  async function start(): Promise<void> {
    await stop();
    const dir = configDir();
    const defaults = await loadDefaults(dir, warn);
    const documents = await listUnitDocuments(dir, warn);
    for (const document of documents) {
      const unit = resolveUnit(document, defaults, document.workspaceId, now());
      if (!unit.knowledge.enabled) continue;
      const list: MarkdownWatcher[] = [];
      for (const project of unit.projects) {
        const workspaceId = unit.workspaceId;
        const watcher = createMarkdownWatcher({
          docsRoot: join(project.root, project.docsRoot),
          fs,
          debounceMs,
          pollIntervalMs,
          onChange: (changedPaths) => {
            void refresh(workspaceId).catch((error) => {
              warn(
                `${LOG_PREFIX} 知识索引自动刷新失败（${workspaceId}，变更：${changedPaths.join(', ')}）：${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
            });
          },
        });
        watcher.start();
        list.push(watcher);
      }
      if (list.length > 0) watchers.set(unit.workspaceId, list);
    }
  }

  async function stop(): Promise<void> {
    for (const list of watchers.values()) {
      for (const watcher of list) watcher.stop();
    }
    watchers.clear();
  }

  return { getIndex, refresh, exportLlms, renderInjection, start, stop };
}
