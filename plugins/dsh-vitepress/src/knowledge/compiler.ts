/**
 * 知识索引编译器：把 docsRoot 下的 Markdown 汇成一份导航索引。
 *
 * ## 为什么是「编译」而不是「读」时拼
 *
 * 索引要在**每轮对话**注入，注入前必须已经有一份快照；把扫描结果编译成
 * 纯数据（{@link KnowledgeIndex}），注入、检索、导出三处共用同一份形状，
 * 也就不会各写一套解析逻辑、产出三种口径。
 *
 * ## 扫描边界
 *
 * - 跳过 `.vitepress/`、`node_modules/`、`dist/`、`public/`、隐藏目录；
 * - 目录深度上限（缺省 6）、页数上限（缺省 500），避免把超大文档树拖进内存；
 * - 只读 `.md` / `.markdown`，其它资源文件跳过。
 *
 * @module dsh-vitepress/knowledge/compiler
 */
import { readdir, readFile, stat } from 'node:fs/promises';

import type { KnowledgeEntry, KnowledgeFs, KnowledgeIndex } from './types.ts';

/**
 * 平台无关的路径拼接：一律用 `/`。
 *
 * 索引条目路径会落盘（store）、会写进 llms.txt、还要和 `resolveDocsPath`
 * 的相对路径对齐；如果用 `node:path.join`，Windows 下会得到 `api\ref.md`，
 * 同一份文档在不同平台产出两种路径形态，跨平台比对与检索都会失配。
 * Node 的 fs 在 Windows 上同样接受 `/` 分隔符。
 */
function joinPath(dir: string, name: string): string {
  if (dir === '') return name;
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`;
}

/** 扫描时跳过的目录名。 */
const SKIPPED_DIRS = new Set([
  '.vitepress',
  'node_modules',
  'dist',
  'public',
  '.git',
]);

/** 扫描深度上限（相对 docsRoot）。 */
export const MAX_SCAN_DEPTH = 6;

/** 扫描页数上限。 */
export const MAX_SCAN_PAGES = 500;

/** 生产用文件读接口（node fs）。 */
export function createNodeKnowledgeFs(): KnowledgeFs {
  return {
    async readDir(dir) {
      try {
        const entries = await readdir(dir, { withFileTypes: true });
        return entries.map((entry) => ({
          name: entry.name,
          isDirectory: entry.isDirectory(),
        }));
      } catch {
        return [];
      }
    },
    async readFile(path) {
      return readFile(path, 'utf8');
    },
    async stat(path) {
      try {
        const info = await stat(path);
        return { mtimeMs: info.mtimeMs };
      } catch {
        return null;
      }
    },
  };
}

/** 极简 frontmatter 解析：只取 `key: value` 形态，异常值忽略。 */
export function parseFrontmatter(source: string): {
  data: Record<string, string>;
  body: string;
} {
  const normalized = source.replace(/^\uFEFF/, '');
  if (!normalized.startsWith('---')) {
    return { data: {}, body: normalized };
  }
  const end = normalized.indexOf('\n---', 3);
  if (end < 0) {
    return { data: {}, body: normalized };
  }
  const block = normalized.slice(3, end);
  const body = normalized.slice(end + 4).replace(/^\r?\n/, '');
  const data: Record<string, string> = {};
  for (const line of block.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (match === null) continue;
    const key = match[1];
    const raw = (match[2] ?? '').trim();
    if (key === undefined) continue;
    data[key] = raw.replace(/^['"]|['"]$/g, '');
  }
  return { data, body };
}

/** 取正文首个非标题段落作为摘要。 */
export function firstParagraph(body: string): string {
  for (const block of body.split(/\r?\n\r?\n/)) {
    const text = block.trim();
    if (text === '' || text.startsWith('#') || text.startsWith('---')) {
      continue;
    }
    return text.replace(/\s+/g, ' ').slice(0, 200);
  }
  return '';
}

/** 取标题层级（`##` 及更深）。 */
export function extractHeadings(body: string): string[] {
  const headings: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = /^(#{2,6})\s+(.+)$/.exec(line);
    if (match === null) continue;
    const title = (match[2] ?? '').trim();
    if (title !== '') headings.push(title);
  }
  return headings;
}

/** 取正文首个一级标题。 */
export function firstHeading(body: string): string | undefined {
  for (const line of body.split(/\r?\n/)) {
    const match = /^#\s+(.+)$/.exec(line);
    if (match !== null) {
      const title = (match[1] ?? '').trim();
      if (title !== '') return title;
    }
  }
  return undefined;
}

/** 从标题/摘要/层级里抽关键词（中文按字词切，英文按词切）。 */
export function extractKeywords(texts: string[]): string[] {
  const keywords = new Set<string>();
  for (const text of texts) {
    for (const token of text.split(
      /[\s,，。.;；:：!！?？()（）[\]【】"'`]+/u,
    )) {
      const word = token.trim().toLowerCase();
      if (word.length < 2) continue;
      keywords.add(word);
    }
  }
  return [...keywords].sort();
}

/** 编译入参。 */
export interface CompileOptions {
  /** 文档根绝对路径。 */
  docsRoot: string;
  /** 文件读接口（缺省走 node fs）。 */
  fs?: KnowledgeFs;
  /** 页数上限。 */
  maxPages?: number;
  /** 深度上限。 */
  maxDepth?: number;
  /** 时钟（缺省 Date.now）。 */
  now?: () => number;
}

/**
 * 编译知识索引。
 *
 * @param options 编译参数。
 * @returns 索引快照（entries 按 path 升序）。
 */
export async function compileKnowledgeIndex(
  options: CompileOptions,
): Promise<KnowledgeIndex> {
  const fs = options.fs ?? createNodeKnowledgeFs();
  const maxPages = options.maxPages ?? MAX_SCAN_PAGES;
  const maxDepth = options.maxDepth ?? MAX_SCAN_DEPTH;
  const now = options.now ?? (() => Date.now());
  const entries: KnowledgeEntry[] = [];

  const walk = async (
    dir: string,
    relative: string,
    depth: number,
  ): Promise<void> => {
    if (depth > maxDepth || entries.length >= maxPages) return;
    const children = await fs.readDir(dir);
    const names = children
      .filter((child) => !child.name.startsWith('.'))
      .filter((child) => !(child.isDirectory && SKIPPED_DIRS.has(child.name)))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const child of names) {
      if (entries.length >= maxPages) return;
      const childPath = joinPath(dir, child.name);
      const childRelative =
        relative === '' ? child.name : `${relative}/${child.name}`;
      if (child.isDirectory) {
        await walk(childPath, childRelative, depth + 1);
        continue;
      }
      if (!/\.(md|markdown)$/i.test(child.name)) continue;
      const source = await fs.readFile(childPath);
      const { data, body } = parseFrontmatter(source);
      const heading = firstHeading(body);
      const title =
        data['title'] ??
        heading ??
        childRelative.split('/').pop() ??
        child.name;
      const description = data['description'] ?? firstParagraph(body);
      const headings = extractHeadings(body);
      const info = await fs.stat(childPath);
      entries.push({
        path: childRelative,
        title,
        description,
        headings,
        keywords: extractKeywords([title, description, ...headings]),
        updatedAt: new Date(info?.mtimeMs ?? now()).toISOString(),
      });
    }
  };

  await walk(options.docsRoot, '', 0);
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { entries, scannedAt: new Date(now()).toISOString() };
}
