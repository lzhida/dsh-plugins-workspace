import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';

import { loadWorkspaceUnit, updateWorkspaceUnit } from '../store.ts';
import {
  INIT_CONFIG_FILE,
  INIT_SCRIPT_BUILD,
  INIT_SCRIPT_DEV,
  INIT_SCRIPT_PREVIEW,
  INIT_TOOL,
  buildLocales,
  createInitTool,
  deriveSiteMetadata,
  detectPackageManager,
  detectProjectLang,
  parseAppearance,
  renderConfigMts,
  renderGuideMd,
  renderIndexMd,
  toGithubUrl,
} from './init-tool.ts';

const temps: string[] = [];

/** 建一个临时项目根。 */
async function makeRoot(prefix = 'dsh-vp-init-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of temps.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

/** 假工作区注册表。 */
function fakeWorkspaces(id = 'ws-1', path = 'E:\\proj') {
  return {
    resolveByPath: async (): Promise<{ id: string; path: string }> => ({
      id,
      path,
    }),
    list: () => [{ id, path }],
  };
}

/** 最小 ToolRunContext。 */
function runCtx(cwd = 'E:\\proj'): ToolRunContext {
  return {
    agent: { session: { header: { cwd } } },
  } as unknown as ToolRunContext;
}

/** 最小 cordis Context。 */
function stubCtx(): Context {
  return { get: () => undefined } as unknown as Context;
}

/** 调一次工具。 */
async function run(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  exec = runCtx(),
): Promise<Record<string, unknown>> {
  const execute = tool.execute as (
    args: Record<string, unknown>,
    exec: ToolRunContext,
  ) => Promise<Record<string, unknown>>;
  return execute(args, exec);
}

describe('dsh-vitepress', () => {
  describe('createInitTool', () => {
    it('工具名为 vitepress_init 且输出 schema 被归一为 {}', () => {
      const tool = createInitTool(stubCtx(), {
        configDir: () => 'E:\\cfg',
        workspaces: fakeWorkspaces(),
      });
      expect(tool.name).toBe(INIT_TOOL);
      expect(tool.name).toBe('vitepress_init');
      expect(tool.output?.schema).toEqual({});
    });

    it('新建骨架：index.md + config.mts + package.json 三个脚本', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, { root, title: '演示站' });
      expect(result.created).toBe(true);

      const index = await readFile(join(root, 'docs', 'index.md'), 'utf8');
      expect(index).toContain('layout: home');
      expect(index).toContain('演示站');

      const config = await readFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        'utf8',
      );
      expect(config).toContain("import { defineConfig } from 'vitepress'");
      expect(config).toContain('演示站');

      const pkg = JSON.parse(
        await readFile(join(root, 'package.json'), 'utf8'),
      ) as {
        devDependencies?: Record<string, string>;
        scripts?: Record<string, string>;
      };
      expect(pkg.devDependencies?.vitepress).toBeTypeOf('string');
      expect(pkg.scripts?.[INIT_SCRIPT_DEV]).toContain('vitepress dev');
      expect(pkg.scripts?.[INIT_SCRIPT_BUILD]).toContain('vitepress build');
      expect(pkg.scripts?.[INIT_SCRIPT_PREVIEW]).toContain('vitepress preview');
    });

    it('已有 .vitepress 时拒绝覆盖并返回冲突', async () => {
      const root = await makeRoot();
      await mkdir(join(root, 'docs', '.vitepress'), { recursive: true });
      await writeFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        '// 用户手写配置\n',
        'utf8',
      );
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, { root });
      expect(result.created).toBe(false);
      expect(result.conflicts).toHaveLength(1);

      // 用户手写内容必须原样保留。
      const config = await readFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        'utf8',
      );
      expect(config).toBe('// 用户手写配置\n');
    });

    it('已有 docs:dev 脚本时也判为冲突', async () => {
      const root = await makeRoot();
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({ scripts: { 'docs:dev': 'vitepress dev docs' } }),
        'utf8',
      );
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, { root });
      expect(result.created).toBe(false);
      expect(String(result.conflicts)).toContain('docs:dev');
    });

    it('force 时覆盖已有配置', async () => {
      const root = await makeRoot();
      await mkdir(join(root, 'docs', '.vitepress'), { recursive: true });
      await writeFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        '// old\n',
        'utf8',
      );
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, { root, force: true });
      expect(result.created).toBe(true);
      const config = await readFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        'utf8',
      );
      expect(config).toContain('defineConfig');
    });

    it('不装依赖，返回体给出 install 提示', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, { root });
      expect(String(result.installHint)).toContain('install');
      // 没有 node_modules 产出。
      await expect(
        readFile(join(root, 'node_modules', 'vitepress'), 'utf8'),
      ).rejects.toThrow();
    });

    it('重复 init 保留既有登记的 mode/docsRoot/port/customContext（V2 评审 MUST-FIX 7）', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      await run(tool, { root, register: true });
      // 用户后续在面板把 mode 改成 preview、port 改 4321，并补了 customContext。
      await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
        const projects = document.projects ?? [];
        projects[0] = {
          ...projects[0]!,
          mode: 'preview',
          port: 4321,
          customContext: { notes: '写作约束' },
        };
        document.projects = projects;
      });

      const result = await run(tool, { root, register: true, force: true });
      expect(result.created).toBe(true);
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.projects[0]?.mode).toBe('preview');
      expect(unit.projects[0]?.port).toBe(4321);
      expect(unit.projects[0]?.customContext?.notes).toBe('写作约束');
    });

    it('登记到工作区后可在配置单元里读到', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      await run(tool, { root, register: true });
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.projects).toHaveLength(1);
      // normalizeRoot 只去尾部分隔符，不统一分隔符风格（卡 2 既定语义）。
      expect(unit.projects[0]?.root).toBe(root);
    });

    it('register=false 时只落文件不登记', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, { root, register: false });
      expect(result.registered).toBe(false);
      const unit = await loadWorkspaceUnit(configDir, 'ws-1');
      expect(unit.projects).toHaveLength(0);
    });

    it('docsRoot 逃出项目根时拒绝', async () => {
      const root = await makeRoot();
      const tool = createInitTool(stubCtx(), {
        configDir: () => 'E:\\cfg',
        workspaces: fakeWorkspaces('ws-1', root),
      });
      await expect(run(tool, { root, docsRoot: '../escape' })).rejects.toThrow(
        /docsRoot/,
      );
    });

    it('非默认 defaultTheme 只提示不自动安装', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
        document.defaultTheme = '@vuepress/theme-default';
      });
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, { root });
      expect(String(result.themeHint)).toContain('需自行安装');
      // 依赖里不该出现社区主题。
      const pkg = JSON.parse(
        await readFile(join(root, 'package.json'), 'utf8'),
      ) as { devDependencies?: Record<string, string> };
      expect(pkg.devDependencies?.['@vuepress/theme-default']).toBeUndefined();
    });

    it('i18n 开启时写入 locales 骨架', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
        document.i18n = { enabled: true };
      });
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, { root });
      expect(result.i18n).toBe(true);
      const config = await readFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        'utf8',
      );
      expect(config).toContain('locales');
      // 官方语义：root 是默认语言（不带 link），子 locale 带 /<键>/ 入口。
      expect(config).toMatch(
        /'root': \{ label: '[^']+', lang: '[a-z]{2}-[A-Z]{2}' \}/,
      );
      // 多语言时子 locale 带独立 themeConfig，所以这里按多行结构匹配。
      const subKey = config.match(
        /'([a-z]{2})': \{\s*\n\s*label: '[^']+',\s*\n\s*lang: '[a-z]{2}-[A-Z]{2}',\s*\n\s*link: '\/([a-z]{2})\/'/,
      );
      expect(subKey).not.toBeNull();
      const key = subKey?.[1] ?? '';
      expect(key).not.toBe('');
      await expect(
        readFile(join(root, 'docs', key, 'index.md'), 'utf8'),
      ).resolves.toContain('layout: home');
      await expect(
        readFile(join(root, 'docs', key, 'guide', 'index.md'), 'utf8'),
      ).resolves.toContain('layout: doc');
    });

    it('i18n 关闭时不写 locales', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      await run(tool, { root });
      const config = await readFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        'utf8',
      );
      expect(config).not.toContain('locales');
    });

    it('站点元数据从 package.json 推导 title/description/lang 与 socialLinks', async () => {
      const root = await makeRoot();
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({
          name: 'vitepress-demo',
          description: '示例站点：中文文档',
          repository: 'git+https://github.com/acme/demo.git',
        }),
        'utf8',
      );
      await writeFile(
        join(root, 'README.md'),
        '这是一个中文项目，文档用中文写。',
        'utf8',
      );
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, { root });
      expect(result.title).toBe('vitepress-demo');
      expect(result.lang).toBe('zh-CN');

      const config = await readFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        'utf8',
      );
      expect(config).toContain("title: 'vitepress-demo'");
      expect(config).toContain("description: '示例站点：中文文档'");
      expect(config).toContain("lang: 'zh-CN'");
      expect(config).toContain(
        "socialLinks: [{ icon: 'github', link: 'https://github.com/acme/demo' }]",
      );
    });

    it('首页用 home 布局并带官方 hero / features 结构', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      await run(tool, { root });
      const index = await readFile(join(root, 'docs', 'index.md'), 'utf8');
      expect(index.startsWith('---\nlayout: home')).toBe(true);
      expect(index).toContain('hero:');
      expect(index).toContain('tagline:');
      expect(index).toContain('actions:');
      expect(index).toContain('features:');
      expect(index).toContain('icon:');
      // layout 是 frontmatter 概念，不能落到 config.mts 顶层。
      const config = await readFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        'utf8',
      );
      expect(config).not.toMatch(/(^|\n)\s*layout\s*:/);
    });

    it('指南页用 doc 布局，首页的 /guide/ 按钮有落点', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, { root });
      expect(result.files).toContain('docs/guide/index.md');
      const guide = await readFile(
        join(root, 'docs', 'guide', 'index.md'),
        'utf8',
      );
      expect(guide.startsWith('---\nlayout: doc')).toBe(true);
    });

    it('config 用 defineConfig 包裹且 themeConfig 覆盖官方最小可用集', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      await run(tool, { root });
      const config = await readFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        'utf8',
      );
      expect(config).toContain("import { defineConfig } from 'vitepress'");
      expect(config).toContain('export default defineConfig({');
      expect(config).toContain('themeConfig: {');
      for (const key of [
        'nav:',
        'sidebar:',
        'outline:',
        'socialLinks:',
        'lastUpdated: {',
      ]) {
        expect(config).toContain(key);
      }
    });

    it('titleTemplate / favicon / appearance / lastUpdated 参数落到配置里', async () => {
      const root = await makeRoot();
      const configDir = await makeTempConfig();
      const tool = createInitTool(stubCtx(), {
        configDir: () => configDir,
        workspaces: fakeWorkspaces('ws-1', root),
      });

      const result = await run(tool, {
        root,
        titleTemplate: ':title | 演示站',
        favicon: '/logo.svg',
        appearance: 'off',
        lastUpdated: false,
      });
      expect(result.appearance).toBe('off');
      expect(result.lastUpdated).toBe(false);

      const config = await readFile(
        join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
        'utf8',
      );
      expect(config).toContain("titleTemplate: ':title | 演示站'");
      expect(config).toContain(
        "head: [['link', { rel: 'icon', href: '/logo.svg' }]]",
      );
      expect(config).toContain('appearance: false');
      expect(config).not.toContain('lastUpdated');
    });

    it('favicon 不以 / 开头时拒绝（避免写成站点外路径）', async () => {
      const root = await makeRoot();
      const tool = createInitTool(stubCtx(), {
        configDir: () => 'E:\\cfg',
        workspaces: fakeWorkspaces('ws-1', root),
      });
      await expect(run(tool, { root, favicon: 'logo.svg' })).rejects.toThrow(
        /favicon/,
      );
    });
  });

  describe('renderIndexMd / renderConfigMts', () => {
    it('首页带 home layout 与标题', () => {
      const md = renderIndexMd('我的站');
      expect(md.startsWith('---\nlayout: home')).toBe(true);
      expect(md).toContain('我的站');
    });

    it('appearance 三档按官方枚举映射', () => {
      const auto = renderConfigMts({ title: 'T', defaultTheme: 'default' });
      expect(auto).toContain('appearance: true');
      const dark = renderConfigMts({
        title: 'T',
        defaultTheme: 'default',
        appearance: 'dark',
      });
      expect(dark).toContain("appearance: 'dark'");
      const off = renderConfigMts({
        title: 'T',
        defaultTheme: 'default',
        appearance: 'off',
      });
      expect(off).toContain('appearance: false');
    });

    it('lastUpdated 默认开（Git 时间戳 + 自定义文案）', () => {
      const config = renderConfigMts({ title: 'T', defaultTheme: 'default' });
      expect(config).toContain('lastUpdated: true');
      expect(config).toContain("lastUpdated: { text: '最后更新于' }");
    });

    it('locales 里 root 不带 link、子 locale 带 /<键>/ 入口', () => {
      const config = renderConfigMts({
        title: 'T',
        defaultTheme: 'default',
        locales: {
          root: { label: '简体中文', lang: 'zh-CN' },
          en: { label: 'English', lang: 'en-US', link: '/en/' },
        },
      });
      expect(config).toContain("'root': { label: '简体中文', lang: 'zh-CN' }");
      expect(config).toContain(
        "'en': { label: 'English', lang: 'en-US', link: '/en/' }",
      );
      // 官方语义提醒（root 是默认语言）必须写进生成的配置里。
      expect(config).toContain('locales.root 是默认语言');
    });

    it('repository 能归一成 GitHub 地址时才写 socialLinks', () => {
      const withRepo = renderConfigMts({
        title: 'T',
        defaultTheme: 'default',
        repository: 'git@github.com:acme/demo.git',
      });
      expect(withRepo).toContain(
        "socialLinks: [{ icon: 'github', link: 'https://github.com/acme/demo' }]",
      );
      const withoutRepo = renderConfigMts({
        title: 'T',
        defaultTheme: 'default',
        repository: 'https://gitlab.com/acme/demo',
      });
      expect(withoutRepo).toContain('socialLinks: []');
    });

    it('指南页带 doc 布局与 sidebar 指引', () => {
      const md = renderGuideMd('我的站');
      expect(md.startsWith('---\nlayout: doc')).toBe(true);
      expect(md).toContain('我的站');
      expect(md).toContain('themeConfig.sidebar');
      expect(md).toContain('layout: page');
    });

    it('srcDir 为默认 docs 时不写入（保持配置最简）', () => {
      const config = renderConfigMts({
        title: 'T',
        srcDir: 'docs',
        defaultTheme: 'default',
      });
      expect(config).not.toContain('srcDir');
    });

    it('任何 srcDir 入参都不写入（VitePress v1 相对 docsRoot 解析，写了必双重解析）', () => {
      // V2 评审 MUST-FIX 1：vitepress dev <docsRoot> 使 root = <docsRoot>，
      // srcDir 再写 docsRoot 会解析到 <docsRoot>/<docsRoot>。工具契约改为
      // 永不写 srcDir（VitePress 默认 '.' 已是正确语义）。
      const config = renderConfigMts({
        title: 'T',
        srcDir: 'website',
        defaultTheme: 'default',
      });
      expect(config).not.toContain('srcDir');
    });
  });

  describe('detectPackageManager / detectProjectLang', () => {
    it('按 lock 文件探测包管理器', async () => {
      const pnpmRoot = await makeRoot();
      await writeFile(join(pnpmRoot, 'pnpm-lock.yaml'), '', 'utf8');
      expect(await detectPackageManager(pnpmRoot)).toBe('pnpm');

      const npmRoot = await makeRoot();
      await writeFile(join(npmRoot, 'package-lock.json'), '{}', 'utf8');
      expect(await detectPackageManager(npmRoot)).toBe('npm');

      // 全无 lock 文件时回落 pnpm。
      expect(await detectPackageManager(await makeRoot())).toBe('pnpm');
    });

    it('项目 README 中文为主时判 zh', async () => {
      const root = await makeRoot();
      await writeFile(
        join(root, 'README.md'),
        '这是一个中文项目，文档用中文写。',
        'utf8',
      );
      expect(await detectProjectLang(root)).toBe('zh');
    });

    it('项目 README 英文为主时判 en', async () => {
      const root = await makeRoot();
      await writeFile(
        join(root, 'README.md'),
        'This is an English project with English docs only.',
        'utf8',
      );
      expect(await detectProjectLang(root)).toBe('en');
    });
  });

  describe('toGithubUrl / deriveSiteMetadata / parseAppearance / buildLocales', () => {
    it('toGithubUrl 归一 https / git+ / ssh / github: / 裸 owner-repo 五种形态', () => {
      expect(toGithubUrl('https://github.com/acme/demo')).toBe(
        'https://github.com/acme/demo',
      );
      expect(toGithubUrl('git+https://github.com/acme/demo.git')).toBe(
        'https://github.com/acme/demo',
      );
      expect(toGithubUrl('git@github.com:acme/demo.git')).toBe(
        'https://github.com/acme/demo',
      );
      expect(toGithubUrl('github:acme/demo')).toBe(
        'https://github.com/acme/demo',
      );
      expect(toGithubUrl('acme/demo')).toBe('https://github.com/acme/demo');
      // 非 GitHub 仓库不猜，直接放弃图标。
      expect(toGithubUrl('https://gitlab.com/acme/demo')).toBeUndefined();
      expect(toGithubUrl(undefined)).toBeUndefined();
      expect(toGithubUrl('   ')).toBeUndefined();
    });

    it('deriveSiteMetadata 缺 package.json 时回退目录名与语言探测', () => {
      const metadata = deriveSiteMetadata({}, 'E:\\proj\\my-docs', 'en');
      expect(metadata.title).toBe('my-docs');
      expect(metadata.lang).toBe('en-US');
      expect(metadata.description).toBeUndefined();
      expect(metadata.repository).toBeUndefined();
    });

    it('deriveSiteMetadata 认 repository 的对象形态', () => {
      const metadata = deriveSiteMetadata(
        { name: 'demo', repository: { url: 'github:acme/demo' } },
        'E:\\proj',
        'zh',
      );
      expect(metadata.title).toBe('demo');
      expect(metadata.lang).toBe('zh-CN');
      expect(metadata.repository).toBe('github:acme/demo');
    });

    it('parseAppearance 缺省 auto，非法值报错', () => {
      expect(parseAppearance(undefined)).toBe('auto');
      expect(parseAppearance('dark')).toBe('dark');
      expect(() => parseAppearance('light')).toThrow(/appearance/);
    });

    it('buildLocales 让主语言落 root、次语言带 link 入口', async () => {
      const zhRoot = await makeRoot();
      await writeFile(
        join(zhRoot, 'README.md'),
        '这是一个中文项目，文档用中文写。',
        'utf8',
      );
      const zhLocales = await buildLocales(zhRoot);
      expect(zhLocales.root?.lang).toBe('zh-CN');
      expect(zhLocales.root?.link).toBeUndefined();
      expect(zhLocales.en?.link).toBe('/en/');

      const enRoot = await makeRoot();
      await writeFile(
        join(enRoot, 'README.md'),
        'This is an English project with English docs only.',
        'utf8',
      );
      const enLocales = await buildLocales(enRoot);
      expect(enLocales.root?.lang).toBe('en-US');
      expect(enLocales.zh?.link).toBe('/zh/');
    });
  });
});

/** 建一个临时配置目录。 */
async function makeTempConfig(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vp-init-cfg-'));
  temps.push(dir);
  return dir;
}

describe('dsh-vitepress', () => {
  it('默认生成多页骨架，并按目录推断 nav/sidebar', async () => {
    const root = await makeRoot();
    const configDir = await makeTempConfig();
    const tool = createInitTool(stubCtx(), {
      configDir: () => configDir,
      workspaces: fakeWorkspaces('ws-1', root),
    });

    const result = await run(tool, { root });
    expect(result.created).toBe(true);
    for (const rel of [
      'docs/index.md',
      'docs/getting-started.md',
      'docs/guide/index.md',
      'docs/reference/index.md',
      'docs/api/index.md',
      'docs/faq.md',
      'docs/changelog.md',
    ]) {
      expect(result.files).toContain(rel);
    }
    const home = await readFile(join(root, 'docs', 'index.md'), 'utf8');
    expect(home).toContain('layout: home');
    expect(home).toContain('link: /getting-started');

    const config = await readFile(
      join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
      'utf8',
    );
    expect(config).toContain("link: '/guide/'");
    expect(config).toContain("link: '/reference/'");
    expect(config).toContain("search: { provider: 'local' }");
    // 首页不是侧栏条目（由站点标题承载）。
    expect(config).not.toContain("{ text: 'Index'");
  });

  it('only 裁剪分节，未列出的分节不生成', async () => {
    const root = await makeRoot();
    const configDir = await makeTempConfig();
    const tool = createInitTool(stubCtx(), {
      configDir: () => configDir,
      workspaces: fakeWorkspaces('ws-1', root),
    });

    const result = await run(tool, { root, sections: ['guide'] });
    expect(result.files).toContain('docs/guide/index.md');
    expect(result.files).not.toContain('docs/api/index.md');
    expect(result.files).not.toContain('docs/faq.md');
    // 首页 hero 主按钮在 getting-started 缺席时回落到 /guide/。
    const home = await readFile(join(root, 'docs', 'index.md'), 'utf8');
    expect(home).toContain('link: /guide/');
  });

  it('sections 为空数组时首页不出按钮（没有页面可指，避免死链）', async () => {
    const root = await makeRoot();
    const configDir = await makeTempConfig();
    const tool = createInitTool(stubCtx(), {
      configDir: () => configDir,
      workspaces: fakeWorkspaces('ws-1', root),
    });

    const result = await run(tool, { root, sections: [] });
    expect(result.created).toBe(true);
    expect(result.files).toContain('docs/index.md');
    expect(result.files).not.toContain('docs/guide/index.md');
    const home = await readFile(join(root, 'docs', 'index.md'), 'utf8');
    expect(home).toContain('layout: home');
    expect(home).not.toContain('actions:');
  });

  it('README 收编首页按已选分节出按钮', async () => {
    const root = await makeRoot();
    await writeFile(
      join(root, 'README.md'),
      '# 演示项目\n\n这是一个用 README 当首页的项目，按钮必须指向已生成的分节。\n',
      'utf8',
    );
    const configDir = await makeTempConfig();
    const tool = createInitTool(stubCtx(), {
      configDir: () => configDir,
      workspaces: fakeWorkspaces('ws-1', root),
    });

    await run(tool, { root, sections: ['guide'] });
    const home = await readFile(join(root, 'docs', 'index.md'), 'utf8');
    expect(home).toContain('layout: home');
    // guide 已生成，按钮可以指向它；getting-started 未生成，绝不能出现。
    expect(home).toContain('link: /guide/');
    expect(home).not.toContain('link: /getting-started');
  });

  it('i18n 子语言首页按钮指向本语言的页面', async () => {
    const root = await makeRoot();
    const configDir = await makeTempConfig();
    await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
      document.i18n = { enabled: true };
    });
    const tool = createInitTool(stubCtx(), {
      configDir: () => configDir,
      workspaces: fakeWorkspaces('ws-1', root),
    });

    const result = await run(tool, { root });
    const written = (result.files ?? []) as string[];
    const localeKey: string | undefined = written
      .map((file: string) => /^docs\/([a-z]{2})\/index\.md$/.exec(file)?.[1])
      .find((key: string | undefined): key is string => key !== undefined);
    expect(localeKey).toBeDefined();
    if (localeKey === undefined) return;
    const localeHome = await readFile(
      join(root, 'docs', localeKey, 'index.md'),
      'utf8',
    );
    // 按钮带 /<键>/ 前缀：子语言首页不能把人带回主语言。
    expect(localeHome).toContain(`link: /${localeKey}/getting-started`);
    expect(localeHome).not.toContain('link: /getting-started');
  });

  it('sections 含未知分节时报 invalidInput', async () => {
    const root = await makeRoot();
    const configDir = await makeTempConfig();
    const tool = createInitTool(stubCtx(), {
      configDir: () => configDir,
      workspaces: fakeWorkspaces('ws-1', root),
    });

    await expect(
      run(tool, { root, sections: ['guide', 'nope'] }),
    ).rejects.toThrow(/未知分节：nope/);
  });

  it('sidebar 按数字前缀排序，中文目录也稳定', async () => {
    const root = await makeRoot();
    await mkdir(join(root, 'docs', 'guide'), { recursive: true });
    await writeFile(
      join(root, 'docs', 'guide', '2-安装.md'),
      '# 安装\n',
      'utf8',
    );
    await writeFile(
      join(root, 'docs', 'guide', '10-配置.md'),
      '# 配置\n',
      'utf8',
    );
    const configDir = await makeTempConfig();
    const tool = createInitTool(stubCtx(), {
      configDir: () => configDir,
      workspaces: fakeWorkspaces('ws-1', root),
    });

    await run(tool, { root });
    const config = await readFile(
      join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
      'utf8',
    );
    const first = config.indexOf('/guide/2-');
    const second = config.indexOf('/guide/10-');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    // 标题取一级标题而非文件名。
    expect(config).toContain("text: '安装'");
  });

  it('README 收编为首页：正文进 index.md，原文件不改动', async () => {
    const root = await makeRoot();
    await writeFile(
      join(root, 'README.md'),
      '# 我的项目\n\n一句话介绍。\n\n![截图](./assets/a.png)\n',
      'utf8',
    );
    const configDir = await makeTempConfig();
    const tool = createInitTool(stubCtx(), {
      configDir: () => configDir,
      workspaces: fakeWorkspaces('ws-1', root),
    });

    const result = await run(tool, { root });
    expect(result.homeSource).toBe('README.md');
    const homeWarnings = (result.homeWarnings ?? []) as string[];
    expect(homeWarnings).toHaveLength(1);
    expect(homeWarnings[0]).toContain('./assets/a.png');
    const home = await readFile(join(root, 'docs', 'index.md'), 'utf8');
    expect(home).toContain('layout: home');
    expect(home).toContain('一句话介绍。');
    // 一级标题不重复（hero.name 已承担站点标题）。
    expect(home).not.toContain('# 我的项目');
    await expect(readFile(join(root, 'README.md'), 'utf8')).resolves.toContain(
      '# 我的项目',
    );
  });

  it('幂等：已存在的页面跳过且内容不动', async () => {
    const root = await makeRoot();
    await mkdir(join(root, 'docs', 'guide'), { recursive: true });
    await writeFile(
      join(root, 'docs', 'guide', 'index.md'),
      '# 自写\n',
      'utf8',
    );
    const configDir = await makeTempConfig();
    const tool = createInitTool(stubCtx(), {
      configDir: () => configDir,
      workspaces: fakeWorkspaces('ws-1', root),
    });

    const result = await run(tool, { root });
    expect(result.skipped).toContain('docs/guide/index.md');
    expect(result.files).not.toContain('docs/guide/index.md');
    await expect(
      readFile(join(root, 'docs', 'guide', 'index.md'), 'utf8'),
    ).resolves.toBe('# 自写\n');
  });

  it('i18n 开启时每个语言各生成一份骨架与 sidebar', async () => {
    const root = await makeRoot();
    const configDir = await makeTempConfig();
    await updateWorkspaceUnit(configDir, 'ws-1', (document) => {
      document.i18n = { enabled: true };
    });
    const tool = createInitTool(stubCtx(), {
      configDir: () => configDir,
      workspaces: fakeWorkspaces('ws-1', root),
    });

    const result = await run(tool, { root });
    const written = (result.files ?? []) as string[];
    const localeKey: string | undefined = written
      .map(
        (file: string) =>
          /^docs\/([a-z]{2})\/getting-started\.md$/.exec(file)?.[1],
      )
      .find((key: string | undefined): key is string => key !== undefined);
    expect(localeKey).toBeDefined();
    if (localeKey === undefined) return;
    await expect(
      readFile(join(root, 'docs', localeKey, 'index.md'), 'utf8'),
    ).resolves.toContain('layout: home');
    const config = await readFile(
      join(root, 'docs', '.vitepress', INIT_CONFIG_FILE),
      'utf8',
    );
    // 子 locale 有自己的 themeConfig（多语言目录树不混）。
    expect(config).toMatch(
      new RegExp(`link: '/${localeKey}/',\\s*\\n\\s*themeConfig: \\{`),
    );
    expect(config).toContain(`link: '/${localeKey}/guide/'`);
  });
});
