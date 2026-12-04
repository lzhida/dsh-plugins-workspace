import { describe, expect, it } from 'vitest';

import {
  type ScaffoldDirEntry,
  type ScaffoldEntryKind,
  type ScaffoldFs,
  buildNav,
  buildSidebar,
  firstHeading,
  numericPrefix,
  parseFrontmatter,
  scanDocs,
} from './nav.ts';
import {
  DEFAULT_SECTIONS,
  SCAFFOLD_PAGES,
  renderIndexMd,
  resolveHomeLinks,
  sectionLink,
} from './pages.ts';
import { composeHomeFromReadme } from './readme.ts';
import { yamlPlainScalar, yamlScalar } from './yaml.ts';

interface FakeFs {
  fs: ScaffoldFs;
  /** 记录所有读过的路径（用来断言没有越界）。 */
  readPaths: string[];
}

/**
 * 造一个假的文件系统：只认给定的目录表与文件表。
 *
 * @param files 相对路径 → 文件内容。
 * @param dirs 目录路径 → 子条目名。
 * @param kinds 条目路径 → 类型（默认 file）。
 */
function createFakeFs(
  files: Record<string, string>,
  dirs: Record<string, string[]>,
  kinds: Record<string, ScaffoldEntryKind> = {},
): FakeFs {
  const readPaths: string[] = [];
  const fs: ScaffoldFs = {
    exists: async () => true,
    readFile: async (path: string) => {
      readPaths.push(path);
      return files[path] ?? null;
    },
    readDir: async (path: string): Promise<ScaffoldDirEntry[] | null> => {
      const names = dirs[path];
      if (names === undefined) return null;
      return names.map((name) => ({
        name,
        kind: kinds[`${path}/${name}`] ?? 'file',
      }));
    },
  };
  return { fs, readPaths };
}

describe('yaml 转义', () => {
  it('yamlScalar 折叠换行并翻倍单引号', () => {
    expect(yamlScalar("it's")).toBe("'it''s'");
    expect(yamlScalar('a\nb')).toBe("'a b'");
    expect(yamlScalar('a\r\nb')).toBe("'a b'");
    // 孤立 CR 也要压平，否则 YAML 解析器会折行改值。
    expect(yamlScalar('a\rb')).toBe("'a b'");
    expect(yamlScalar('a\nb')).not.toContain('\n');
  });

  it('yamlPlainScalar 只给路径留明文，其余一律加引号', () => {
    expect(yamlPlainScalar('/guide/')).toBe('/guide/');
    expect(yamlPlainScalar('/getting-started')).toBe('/getting-started');
    // 带空格/冒号/换行的值必须进引号，否则 frontmatter 结构会被注入。
    expect(yamlPlainScalar('/a b')).toBe("'/a b'");
    const injected = yamlPlainScalar('/a\n  evil: 1');
    expect(injected.startsWith("'")).toBe(true);
    expect(injected).not.toContain('\n');
    expect(yamlPlainScalar("it's")).toBe("'it''s'");
  });
});

describe('pages 模板', () => {
  it('六类分节都生成非空正文，首页 home / 其余 doc', () => {
    const sections = SCAFFOLD_PAGES.map((page) => page.section);
    expect(sections).toEqual([
      'getting-started',
      'guide',
      'reference',
      'api',
      'faq',
      'changelog',
    ]);
    for (const page of SCAFFOLD_PAGES) {
      const content = page.render('我的站');
      expect(content.length).toBeGreaterThan(50);
      expect(content.startsWith('---\nlayout: doc')).toBe(true);
      expect(content).not.toContain('TODO');
    }
    const home = renderIndexMd('我的站');
    expect(home.startsWith('---\nlayout: home')).toBe(true);
    expect(home).toContain('hero:');
    expect(home).toContain('features:');
  });

  it('首页缺省不出按钮（避免指向未生成页面的死链）', () => {
    const home = renderIndexMd('我的站');
    expect(home.startsWith('---\nlayout: home')).toBe(true);
    expect(home).toContain('hero:');
    expect(home).toContain('features:');
    expect(home).not.toContain('actions:');
  });

  it('首页不写死 /reference/，次按钮由调用方给', () => {
    const home = renderIndexMd('我的站', undefined, '/guide/');
    expect(home).toContain('link: /guide/');
    expect(home).not.toContain('/reference/');
    const withQuick = renderIndexMd('我的站', undefined, '/guide/', '/api/');
    expect(withQuick).toContain('link: /api/');
  });

  it('首页按钮链接不会注入 frontmatter', () => {
    const home = renderIndexMd('我的站', undefined, '/guide/\n  evil: 1');
    const frontmatter = home.split('---')[1] ?? '';
    // 注入内容只能待在引号里，不能变成一个新的键。
    expect(
      frontmatter.split('\n').some((line) => line.trim().startsWith('evil:')),
    ).toBe(false);
    expect(frontmatter).toContain("'/guide/");
  });

  it('resolveHomeLinks 按已选分区给按钮，缺分区不产生死链', () => {
    expect(resolveHomeLinks(DEFAULT_SECTIONS)).toEqual({
      startLink: '/getting-started',
      quickLink: '/reference/',
    });
    expect(resolveHomeLinks(['guide'])).toEqual({
      startLink: '/guide/',
      quickLink: undefined,
    });
    expect(resolveHomeLinks([])).toEqual({});
    expect(sectionLink('faq')).toBe('/faq');
  });
});

describe('readme 收编', () => {
  it('剥 frontmatter 与首个一级标题，正文保留', () => {
    const home = composeHomeFromReadme(
      '---\ntitle: x\n---\n\n# 我的项目\n\n一句话介绍。\n',
      '我的站',
    );
    expect(home.content).toContain('layout: home');
    expect(home.content).toContain('一句话介绍。');
    expect(home.content).not.toContain('# 我的项目');
  });

  it('正文里恰好有分隔线时不吞内容', () => {
    const source = '---\n\n正文第一段。\n\n---\n\n后面还有一段。\n';
    const home = composeHomeFromReadme(source, '我的站');
    expect(home.content).toContain('正文第一段。');
    expect(home.content).toContain('后面还有一段。');
  });

  it('frontmatter 未闭合时整篇当正文', () => {
    const source = '---\ntitle: x\n\n# 标题\n\n正文。\n';
    const home = composeHomeFromReadme(source, '我的站');
    expect(home.content).toContain('正文。');
  });

  it('摘要取正文首个段落，其次才回落入参描述', () => {
    const withParagraph = composeHomeFromReadme(
      '# T\n\n这是 README 的第一段。\n\n第二段。\n',
      '我的站',
      '包描述',
    );
    expect(withParagraph.content).toContain(
      "tagline: '这是 README 的第一段。'",
    );
    const withoutParagraph = composeHomeFromReadme('# T\n', '我的站', '包描述');
    expect(withoutParagraph.content).toContain("tagline: '包描述'");
  });

  it('相对图片只告警不改写，HTML 图片也告警', () => {
    const home = composeHomeFromReadme(
      '# T\n\n![截图](./assets/a.png)\n\n<img src="./assets/b.png" />\n\n![远](https://x.dev/c.png)\n',
      '我的站',
    );
    expect(home.warnings).toHaveLength(2);
    expect(home.warnings[0]).toContain('./assets/a.png');
    expect(home.warnings[1]).toContain('./assets/b.png');
    expect(home.content).toContain('![截图](./assets/a.png)');
  });

  it('未知分区时不写按钮（避免死链），给了分区才写', () => {
    const unknown = composeHomeFromReadme('# T\n\n正文。\n', '我的站');
    expect(unknown.content).not.toContain('actions:');
    const known = composeHomeFromReadme(
      '# T\n\n正文。\n',
      '我的站',
      undefined,
      ['guide'],
    );
    expect(known.content).toContain('link: /guide/');
    expect(known.content).not.toContain('/reference/');
  });
});

describe('nav 扫描与排序', () => {
  it('跳过构建产物/依赖目录、隐藏目录与软链', async () => {
    const { fs, readPaths } = createFakeFs(
      {
        '/docs/keep.md': '# Keep\n',
        '/docs/dist/out.md': '# Out\n',
        '/docs/public/pic.md': '# Pic\n',
        '/docs/.vitepress/cfg.md': '# Cfg\n',
        '/docs/node_modules/x.md': '# Dep\n',
        '/docs/.hidden/h.md': '# Hidden\n',
        '/docs/outside.md': '# Outside\n',
      },
      {
        '/docs': [
          'keep.md',
          'dist',
          'public',
          '.vitepress',
          'node_modules',
          '.hidden',
          'link.md',
        ],
        '/docs/dist': ['out.md'],
        '/docs/public': ['pic.md'],
        '/docs/.vitepress': ['cfg.md'],
        '/docs/node_modules': ['x.md'],
        '/docs/.hidden': ['h.md'],
      },
      {
        '/docs/dist': 'dir',
        '/docs/public': 'dir',
        '/docs/.vitepress': 'dir',
        '/docs/node_modules': 'dir',
        '/docs/.hidden': 'dir',
        '/docs/link.md': 'symlink',
      },
    );
    const pages = await scanDocs(fs, '/docs');
    expect(pages.map((page) => page.rel)).toEqual(['keep.md']);
    for (const path of readPaths) expect(path.startsWith('/docs/')).toBe(true);
  });

  it('含点的目录照常扫描（v1.0 不是文件）', async () => {
    const { fs } = createFakeFs(
      { '/docs/v1.0/api.md': '# API\n' },
      { '/docs': ['v1.0'], '/docs/v1.0': ['api.md'] },
      { '/docs/v1.0': 'dir' },
    );
    const pages = await scanDocs(fs, '/docs');
    expect(pages.map((page) => page.rel)).toEqual(['v1.0/api.md']);
  });

  it('深度与页数上限生效', async () => {
    const files: Record<string, string> = {};
    const dirs: Record<string, string[]> = { '/docs': [] };
    const kinds: Record<string, ScaffoldEntryKind> = {};
    let current = '/docs';
    for (let i = 0; i < 6; i += 1) {
      const next = `${current}/d${i}`;
      files[`${next}/p.md`] = `# P${i}\n`;
      dirs[current] = [...(dirs[current] ?? []), `d${i}`];
      dirs[next] = ['p.md'];
      kinds[next] = 'dir';
      current = next;
    }
    const { fs } = createFakeFs(files, dirs, kinds);
    const deep = await scanDocs(fs, '/docs', { maxDepth: 2 });
    expect(deep.length).toBeGreaterThan(0);
    expect(deep.every((page) => page.rel.split('/').length <= 2)).toBe(true);
    const capped = await scanDocs(fs, '/docs', { maxPages: 2 });
    expect(capped).toHaveLength(2);
  });

  it('注入接口拿到的是正斜杠路径', async () => {
    const { fs, readPaths } = createFakeFs(
      { 'C:/repo/docs/guide/index.md': '# G\n' },
      { 'C:/repo/docs': ['guide'], 'C:/repo/docs/guide': ['index.md'] },
      { 'C:/repo/docs/guide': 'dir' },
    );
    await scanDocs(fs, 'C:\\repo\\docs');
    expect(readPaths).toContain('C:/repo/docs/guide/index.md');
  });

  it('组内顺序：frontmatter order > 数字前缀 > 码点兜底', () => {
    const pages = [
      {
        rel: 'guide/b.md',
        dir: 'guide',
        name: 'b.md',
        title: 'B',
        order: 2,
      },
      {
        rel: 'guide/01-a.md',
        dir: 'guide',
        name: '01-a.md',
        title: 'A',
        order: 1,
      },
      {
        rel: 'guide/a.md',
        dir: 'guide',
        name: 'a.md',
        title: 'A2',
        order: 1,
      },
      {
        rel: 'guide/index.md',
        dir: 'guide',
        name: 'index.md',
        title: 'Index',
        order: Number.NEGATIVE_INFINITY,
      },
    ];
    const group = buildSidebar(pages)[0];
    expect(group?.items.map((item) => item.link)).toEqual([
      '/guide/',
      '/guide/01-a',
      '/guide/a',
      '/guide/b',
    ]);
  });

  it('中文目录名排序确定（不用 localeCompare）', () => {
    const pages = [
      { rel: '中文/a.md', dir: '中文', name: 'a.md', title: 'A', order: 1 },
      { rel: '编程/a.md', dir: '编程', name: 'a.md', title: 'A', order: 1 },
    ];
    const names = buildSidebar(pages).map((group) => group.text);
    const again = buildSidebar(pages).map((group) => group.text);
    expect(names).toEqual(again);
  });

  it('nav 只收有 index 入口的目录', () => {
    const nav = buildNav([
      {
        rel: 'guide/index.md',
        dir: 'guide',
        name: 'index.md',
        title: 'G',
        order: 1,
      },
      { rel: 'loose/a.md', dir: 'loose', name: 'a.md', title: 'A', order: 1 },
    ]);
    expect(nav.map((item) => item.link)).toEqual(['/guide/']);
  });

  it('firstHeading 跳过代码围栏，frontmatter 空块也认', () => {
    expect(firstHeading('---\n---\n\n# 真标题\n\n```sh\n# 注释\n```\n')).toBe(
      '真标题',
    );
    expect(firstHeading('```sh\n# 注释\n```\n\n# 标题\n')).toBe('标题');
    expect(parseFrontmatter('---\n---\nbody')).toEqual({});
    expect(parseFrontmatter('---\ntitle: T\norder: 3\n---\n')).toEqual({
      title: 'T',
      order: 3,
    });
  });

  it('数字前缀：01.md 也算序号', () => {
    expect(numericPrefix('01')).toBe(1);
    expect(numericPrefix('01-安装')).toBe(1);
    expect(numericPrefix('安装')).toBeUndefined();
  });
});
