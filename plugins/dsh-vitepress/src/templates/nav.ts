/**
 * 文档骨架扫描与导航推断（补充卡 B）。
 *
 * 官方 `vitepress init` 只给一个指南页，侧栏得手写；真实站点有十几个目录时，
 * 「加一个目录 → 手动补一组 sidebar」是纯体力活。本模块从 `docsRoot` 下的
 * Markdown 文件反推导航：
 *
 * - **sidebar**：按目录分组，组内顺序 = frontmatter `order` > 文件名数字前缀
 *   （`01-intro.md` → 1）> 无穷大，最后按相对路径码点比较兜底；
 * - **nav**：取顶层目录（最多 6 个），链接指向目录入口；
 * - **排序确定性**：全部用码点比较（不用 `localeCompare`），中文目录名在
 *   任何 locale 下结果一致，单测可锁定。
 *
 * 文件系统一律经注入的 {@link ScaffoldFs}，单测不需要真磁盘（照卡 1 detect 的
 * 注入式读接口范式）。扫描有硬边界：跳过 `.vitepress` / `public` / `dist` /
 * 隐藏目录，软链一律不跟随（防越界），深度 ≤ 4、页数 ≤ 200，绝不做无界递归。
 *
 * 官方参考：`/zh/reference/default-theme-config`（sidebar 支持「目录分组」数组
 * 形态）与 `/zh/guide/routing`（文件路径即路由）。
 *
 * @module dsh-vitepress/templates/nav
 */
import { readFile, readdir, stat } from 'node:fs/promises';

/** 目录条目类型（`symlink` 一律不跟随，避免读出 docsRoot 之外）。 */
export type ScaffoldEntryKind = 'file' | 'dir' | 'symlink' | 'other';

/** 目录条目（非递归）。 */
export interface ScaffoldDirEntry {
  /** 条目名（不含路径）。 */
  name: string;
  /** 条目类型。 */
  kind: ScaffoldEntryKind;
}

/** 注入式文件系统读接口（路径为正斜杠，不存在返回 null/false，不抛错）。 */
export interface ScaffoldFs {
  /** 路径是否存在（文件或目录）。 */
  exists(path: string): Promise<boolean>;
  /** 读文本文件；不存在或不可读返回 null。 */
  readFile(path: string): Promise<string | null>;
  /** 列目录条目（非递归）；不存在返回 null。 */
  readDir(path: string): Promise<ScaffoldDirEntry[] | null>;
}

/** 基于 `node:fs/promises` 的默认实现。 */
export function createNodeScaffoldFs(): ScaffoldFs {
  return {
    exists: async (path: string): Promise<boolean> => {
      try {
        await stat(path);
        return true;
      } catch {
        return false;
      }
    },
    readFile: async (path: string): Promise<string | null> => {
      try {
        return await readFile(path, 'utf8');
      } catch {
        return null;
      }
    },
    readDir: async (path: string): Promise<ScaffoldDirEntry[] | null> => {
      try {
        const entries = await readdir(path, { withFileTypes: true });
        return entries.map((entry) => ({
          name: entry.name,
          kind: entry.isSymbolicLink()
            ? 'symlink'
            : entry.isDirectory()
              ? 'dir'
              : entry.isFile()
                ? 'file'
                : 'other',
        }));
      } catch {
        return null;
      }
    },
  };
}

/** 扫描到的单篇文档。 */
export interface DocPage {
  /** 相对 docsRoot 的路径（正斜杠，含 `.md`）。 */
  rel: string;
  /** 相对 docsRoot 的目录（根为 ''）。 */
  dir: string;
  /** 文件名（不含目录）。 */
  name: string;
  /** 侧栏显示标题：frontmatter `title` > 首个一级标题 > 文件名美化。 */
  title: string;
  /** 排序位：frontmatter `order` > 文件名数字前缀；都没有时 Infinity。 */
  order: number;
}

/** 侧栏条目。 */
export interface SidebarItem {
  text: string;
  link: string;
}

/** 侧栏分组（对应官方 sidebar 的「目录分组」数组形态）。 */
export interface SidebarGroup {
  text: string;
  items: SidebarItem[];
}

/** 导航条目。 */
export interface NavItem {
  text: string;
  link: string;
}

/** 不参与路由的目录（VitePress 约定 + 依赖目录 + 构建产物）。 */
const SKIP_DIRS = new Set(['.vitepress', 'public', 'node_modules', 'dist']);

/** 扫描深度上限（docsRoot 为第 0 层）。 */
export const MAX_SCAN_DEPTH = 4;

/** 扫描页数上限（防呆，避免大仓把 init 拖死）。 */
export const MAX_SCAN_PAGES = 200;

/** 根分组的显示名（docsRoot 顶层的散页）。 */
const ROOT_GROUP_LABEL = '概览';

/** 已知目录的显示名与优先级（未知目录排在它们之后，按码点排序）。 */
const GROUP_PRIORITY: ReadonlyArray<[string, string]> = [
  ['guide', '指南'],
  ['reference', '参考'],
  ['api', 'API'],
  ['faq', 'FAQ'],
  ['changelog', '更新日志'],
];

/** 单篇文档的链接（`index.md` → 目录入口）。 */
export function pageLink(page: DocPage): string {
  if (page.name === 'index.md' || page.name === 'index.markdown') {
    return page.dir === '' ? '/' : `/${page.dir}/`;
  }
  return `/${page.rel.replace(/\.(md|markdown)$/i, '')}`;
}

/** 目录名美化：去掉分隔符、首字母大写；中文名原样保留。 */
export function prettifyName(name: string): string {
  const words = name.replace(/[-_]+/g, ' ').trim();
  if (words.length === 0) return name;
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** 码点比较（稳定、与 locale 无关）。 */
function byCodePoint(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** 分组显示名。 */
export function groupLabel(dir: string): string {
  if (dir === '') return ROOT_GROUP_LABEL;
  const known = GROUP_PRIORITY.find(([key]) => key === dir);
  if (known !== undefined) return known[1];
  return prettifyName(dir);
}

/** 取字符串首个非空片段（frontmatter 值的去引号处理）。 */
function unquote(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2) {
    const first = value.charAt(0);
    const last = value.charAt(value.length - 1);
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/** frontmatter 块里的键行（`key: value`）；用来判断一段是不是 YAML。 */
const YAML_KEY_LINE = /^[A-Za-z0-9_.-]+\s*:/;

/**
 * 拆出 frontmatter 块（行级解析）。
 *
 * 只有首行独立为 `---`、且后面有独立成行的 `---` 才算 frontmatter；空块
 * （`---\n---`）也认。未闭合、或候选块不是 YAML 形态（正文里恰好有分隔线）
 * → 整篇当正文，**绝不吞内容**。
 */
function splitFrontmatter(source: string): { body: string; block: string[] } {
  const lines = source.split(/\r?\n/);
  if ((lines[0] ?? '').trim() !== '---') return { body: source, block: [] };
  for (let index = 1; index < lines.length; index += 1) {
    if ((lines[index] ?? '').trim() !== '---') continue;
    const block = lines.slice(1, index);
    const looksLikeYaml = block.every(
      (line) =>
        line.trim().length === 0 ||
        line.trim().startsWith('#') ||
        YAML_KEY_LINE.test(line),
    );
    if (!looksLikeYaml) return { body: source, block: [] };
    return { body: lines.slice(index + 1).join('\n'), block };
  }
  return { body: source, block: [] };
}

/**
 * 解析 frontmatter 里的 `title` / `order`（不做完整 YAML 解析）。
 *
 * 只认首个 `---` 块里的两个标量键——本模块的用途是排序与显示名，
 * 不需要通用 YAML 解析器（纯 TS 仓库不引依赖）。
 */
export function parseFrontmatter(source: string): {
  title?: string;
  order?: number;
} {
  const { block } = splitFrontmatter(source);
  const out: { title?: string; order?: number } = {};
  for (const line of block) {
    const titleMatch = /^title:\s*(.+)$/.exec(line);
    if (titleMatch !== null && titleMatch[1] !== undefined) {
      const value = unquote(titleMatch[1]);
      if (value.length > 0) out.title = value;
      continue;
    }
    const orderMatch = /^order:\s*(-?\d+)\s*$/.exec(line);
    if (orderMatch !== null && orderMatch[1] !== undefined) {
      out.order = Number.parseInt(orderMatch[1], 10);
    }
  }
  return out;
}

/** 取首个一级标题（跳过 frontmatter 与代码围栏里的 `#`）。 */
export function firstHeading(source: string): string | undefined {
  const { body } = splitFrontmatter(source);
  let inFence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^#\s+(.+?)\s*$/.exec(line);
    if (match !== null && match[1] !== undefined) return match[1].trim();
  }
  return undefined;
}

/** 文件名数字前缀（`01-intro.md` → 1；`01.md` → 1）。 */
export function numericPrefix(name: string): number | undefined {
  const match = /^(\d+)(?:[-_.\s]|$)/.exec(name);
  if (match === null || match[1] === undefined) return undefined;
  return Number.parseInt(match[1], 10);
}

/** 由路径与内容组装一篇文档的元数据。 */
export function describePage(
  rel: string,
  source: string | null,
  defaults?: { order?: number },
): DocPage {
  const segments = rel.split('/');
  const name = segments[segments.length - 1] ?? rel;
  const dir = segments.slice(0, -1).join('/');
  const fm = source === null ? {} : parseFrontmatter(source);
  const heading = source === null ? undefined : firstHeading(source);
  const base = name.replace(/\.(md|markdown)$/i, '');
  const isIndex = base === 'index';
  const fallback =
    isIndex && dir !== ''
      ? prettifyName(dir.split('/').pop() ?? dir)
      : prettifyName(base);
  const order =
    fm.order ??
    defaults?.order ??
    (isIndex
      ? Number.NEGATIVE_INFINITY
      : (numericPrefix(base) ?? Number.POSITIVE_INFINITY));
  return {
    rel,
    dir,
    name,
    title: fm.title ?? heading ?? fallback,
    order,
  };
}

/** 把路径统一成正斜杠（注入接口约定；Windows 上 `node:fs` 同样接受）。 */
function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

/** 拼出注入接口用的路径（正斜杠）。 */
function fsPath(root: string, rel: string): string {
  return rel === '' ? root : `${root}/${rel}`;
}

/**
 * 递归扫描 docsRoot 下的 Markdown 文件。
 *
 * 边界：深度 ≤ {@link MAX_SCAN_DEPTH}（路径最多 4 段）、页数 ≤
 * {@link MAX_SCAN_PAGES}、跳过隐藏目录与 {@link SKIP_DIRS}；**软链一律不
 * 跟随**（docsRoot 内的软链可能指向站点外，跟进去就越界了）。
 *
 * @param fs 注入的文件系统读接口。
 * @param docsRoot 文档根绝对路径。
 * @param options 上限覆盖（测试用）。
 * @returns 文档列表（未排序，排序交给 {@link buildSidebar}）。
 */
export async function scanDocs(
  fs: ScaffoldFs,
  docsRoot: string,
  options: { maxDepth?: number; maxPages?: number } = {},
): Promise<DocPage[]> {
  const maxDepth = options.maxDepth ?? MAX_SCAN_DEPTH;
  const maxPages = options.maxPages ?? MAX_SCAN_PAGES;
  const pages: DocPage[] = [];
  const root = toPosix(docsRoot);

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth >= maxDepth || pages.length >= maxPages) return;
    const entries = await fs.readDir(fsPath(root, dir));
    if (entries === null) return;
    const sorted = entries.slice().sort((a, b) => byCodePoint(a.name, b.name));
    for (const entry of sorted) {
      if (pages.length >= maxPages) return;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      // 软链不跟随：可能是指向 docsRoot 之外的链接，跟进去就越界了。
      if (entry.kind === 'symlink') continue;
      const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.kind === 'file') {
        if (!/\.(md|markdown)$/i.test(entry.name)) continue;
        const source = await fs.readFile(fsPath(root, rel));
        pages.push(describePage(rel, source));
        continue;
      }
      // 其余类型（socket/设备文件等）不递归。
      if (entry.kind !== 'dir') continue;
      await walk(rel, depth + 1);
    }
  };

  await walk('', 0);
  return pages;
}

/** 分组优先级索引（未知目录排在已知识别之后）。 */
function groupRank(dir: string): number {
  if (dir === '') return -1;
  const index = GROUP_PRIORITY.findIndex(([key]) => key === dir);
  return index < 0 ? Number.POSITIVE_INFINITY : index;
}

/**
 * 由扫描结果推断 sidebar。
 *
 * 根目录散页归入「概览」分组并排在最前；其余按目录分组。首页
 * （docsRoot 根的 `index.md`）不进入侧栏——它由站点 logo/标题承载。
 *
 * @param pages 扫描结果。
 * @returns 分组数组；无页面时返回空数组（渲染层据此决定是否写 sidebar）。
 */
export function buildSidebar(pages: DocPage[]): SidebarGroup[] {
  const groups = new Map<string, DocPage[]>();
  for (const page of pages) {
    if (page.dir === '' && /^index\.(md|markdown)$/i.test(page.name)) continue;
    const list = groups.get(page.dir) ?? [];
    list.push(page);
    groups.set(page.dir, list);
  }

  const dirs = [...groups.keys()].sort((a, b) => {
    const rankA = groupRank(a);
    const rankB = groupRank(b);
    if (rankA !== rankB) return rankA < rankB ? -1 : 1;
    return byCodePoint(a, b);
  });

  return dirs.map((dir) => ({
    text: groupLabel(dir),
    items: (groups.get(dir) ?? [])
      .slice()
      .sort((a, b) =>
        a.order === b.order
          ? byCodePoint(a.rel, b.rel)
          : a.order < b.order
            ? -1
            : 1,
      )
      .map((page) => ({ text: page.title, link: pageLink(page) })),
  }));
}

/**
 * 由扫描结果推断 nav。
 *
 * 只取顶层目录（首个路径段），按 {@link buildSidebar} 的分组顺序排列，
 * 最多 6 项——顶栏再多就挤成一排按钮了。根目录的散页不进 nav（首页 hero 的
 * 按钮已经指向快速开始）。**没有 index 入口的目录不进 nav**：否则 `/目录/`
 * 是死链，`vitepress build` 会直接报错。
 *
 * @param pages 扫描结果。
 * @returns 导航条目。
 */
export function buildNav(pages: DocPage[], limit = 6): NavItem[] {
  const dirs: string[] = [];
  for (const page of pages) {
    const top = page.dir.split('/')[0] ?? '';
    if (top === '' || dirs.includes(top)) continue;
    dirs.push(top);
  }
  const withIndex = dirs.filter((dir) =>
    pages.some(
      (page) => page.dir === dir && /^index\.(md|markdown)$/i.test(page.name),
    ),
  );
  return withIndex
    .sort((a, b) => {
      const rankA = groupRank(a);
      const rankB = groupRank(b);
      if (rankA !== rankB) return rankA < rankB ? -1 : 1;
      return byCodePoint(a, b);
    })
    .slice(0, limit)
    .map((dir) => ({ text: groupLabel(dir), link: `/${dir}/` }));
}
