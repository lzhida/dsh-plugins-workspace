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
  createInitTool,
  detectPackageManager,
  detectProjectLang,
  renderConfigMts,
  renderIndexMd,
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
  });

  describe('renderIndexMd / renderConfigMts', () => {
    it('首页带 home layout 与标题', () => {
      const md = renderIndexMd('我的站');
      expect(md.startsWith('---\nlayout: home')).toBe(true);
      expect(md).toContain('我的站');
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
});

/** 建一个临时配置目录。 */
async function makeTempConfig(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vp-init-cfg-'));
  temps.push(dir);
  return dir;
}
