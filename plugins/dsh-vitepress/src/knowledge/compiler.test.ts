/**
 * 知识索引编译器单测（扩 3 · 清单 [1]）。
 *
 * 用假 fs 精确控制目录树，断言四件事：
 *  1. **扫描边界**：`.vitepress/` / `node_modules/` / `dist/` / 隐藏目录被跳过，
 *     只收 `.md` / `.markdown`；
 *  2. **frontmatter 解析**：`title` / `description` 优先于正文推断，异常字段跳过不抛错；
 *  3. **摘要与关键词**：首段取首个非标题段落，关键词来自标题/摘要/层级；
 *  4. **上限与唯一性**：页数上限生效，条目 path 不重复。
 */
import { describe, expect, it } from 'vitest';

import {
  compileKnowledgeIndex,
  extractHeadings,
  extractKeywords,
  firstParagraph,
  parseFrontmatter,
} from './compiler.ts';
import type { KnowledgeDirEntry, KnowledgeFs } from './types.ts';

/** 由「路径 → 内容」构造假 fs。 */
function fakeFs(files: Record<string, string>): KnowledgeFs {
  const dirs = new Map<string, KnowledgeDirEntry[]>();
  dirs.set('', []);
  // 文件挂到所属目录
  for (const path of Object.keys(files)) {
    const parts = path.split('/');
    const name = parts.pop() ?? '';
    const prefix = parts.join('/');
    let acc = '';
    for (const part of parts) {
      acc = acc === '' ? part : `${acc}/${part}`;
      if (!dirs.has(acc)) dirs.set(acc, []);
    }
    dirs.get(prefix)?.push({ name, isDirectory: false });
  }
  // 目录在父目录里出现一次
  for (const dir of [...dirs.keys()]) {
    if (dir === '') continue;
    const parent = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    const name = dir.slice(dir.lastIndexOf('/') + 1);
    dirs.get(parent)?.push({ name, isDirectory: true });
  }
  return {
    async readDir(dir: string): Promise<KnowledgeDirEntry[]> {
      return dirs.get(dir) ?? [];
    },
    async readFile(path: string): Promise<string> {
      const content = files[path];
      if (content === undefined) throw new Error(`not found: ${path}`);
      return content;
    },
    async stat(path: string): Promise<{ mtimeMs: number } | null> {
      return path in files ? { mtimeMs: 1_700_000_000_000 } : null;
    },
  };
}

describe('dsh-vitepress 知识索引编译器', () => {
  it('frontmatter 解析出 title/description，正文与 frontmatter 分离', () => {
    const { data, body } = parseFrontmatter(
      '---\ntitle: 快速开始\ndescription: 五分钟起步\n---\n正文第一段\n',
    );
    expect(data['title']).toBe('快速开始');
    expect(data['description']).toBe('五分钟起步');
    expect(body.trim()).toBe('正文第一段');
  });

  it('空 frontmatter 与异常字段不抛错', () => {
    const empty = parseFrontmatter('---\n---\n正文\n');
    expect(empty.data).toEqual({});
    const weird = parseFrontmatter(
      '---\n: 冒号开头\nnot-a-key: 值\n---\n正文\n',
    );
    expect(weird.data['not-a-key']).toBe('值');
  });

  it('首段摘要跳过标题行，关键词与层级抽取正确', () => {
    const body = '# 标题\n\n第一段摘要。\n\n## 二级标题\n';
    expect(firstParagraph(body)).toBe('第一段摘要。');
    expect(extractHeadings(body)).toEqual(['二级标题']);
    expect(extractKeywords(['快速开始', '五分钟起步'])).toEqual([
      '五分钟起步',
      '快速开始',
    ]);
    expect(extractKeywords(['hello world', 'a'])).toEqual(['hello', 'world']);
  });

  it('扫描跳过 .vitepress/node_modules/dist 与隐藏目录，只收 markdown', async () => {
    const fs = fakeFs({
      'index.md': '# 首页\n\n首页说明。\n',
      'guide/start.md': '# 入门\n\n入门说明。\n',
      '.vitepress/config.md': '# 配置\n\n不该被收录。\n',
      'node_modules/pkg/readme.md': '# 依赖\n\n不该被收录。\n',
      'dist/out.md': '# 产物\n\n不该被收录。\n',
      '.hidden/note.md': '# 隐藏\n\n不该被收录。\n',
      'assets/logo.svg': '<svg></svg>',
    });
    const index = await compileKnowledgeIndex({ docsRoot: '', fs });
    const paths = index.entries.map((entry) => entry.path);
    expect(paths).toContain('index.md');
    expect(paths).toContain('guide/start.md');
    expect(paths).not.toContain('.vitepress/config.md');
    expect(paths).not.toContain('node_modules/pkg/readme.md');
    expect(paths).not.toContain('dist/out.md');
    expect(paths).not.toContain('.hidden/note.md');
    expect(paths).not.toContain('assets/logo.svg');
  });

  it('条目字段完整：title/description/headings/keywords/updatedAt，且 path 唯一', async () => {
    const fs = fakeFs({
      'guide/start.md':
        '---\ntitle: 入门\ndescription: 从零跑通\n---\n# 入门\n\n## 准备环境\n\n正文。\n',
      'api/ref.md': '# API 参考\n\n接口说明。\n',
    });
    const index = await compileKnowledgeIndex({ docsRoot: '', fs });
    const start = index.entries.find(
      (entry) => entry.path === 'guide/start.md',
    );
    expect(start?.title).toBe('入门');
    expect(start?.description).toBe('从零跑通');
    expect(start?.headings).toEqual(['准备环境']);
    expect(start?.keywords.length).toBeGreaterThan(0);
    expect(start?.updatedAt).toBe(new Date(1_700_000_000_000).toISOString());

    const api = index.entries.find((entry) => entry.path === 'api/ref.md');
    expect(api?.title).toBe('API 参考');
    expect(api?.description).toBe('接口说明。');

    const paths = index.entries.map((entry) => entry.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('页数上限生效', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 5; i += 1) files[`page${i}.md`] = `# P${i}\n\n说明。\n`;
    const index = await compileKnowledgeIndex({
      docsRoot: '',
      fs: fakeFs(files),
      maxPages: 2,
    });
    expect(index.entries.length).toBeLessThanOrEqual(2);
  });
});
