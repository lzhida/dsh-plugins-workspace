/**
 * dsh-vitepress 检测纯函数单测。
 *
 * 覆盖：依赖信号三字段、结构信号四种扩展名、脚本信号反解、Vue 与纯 TS
 * 语境差异、hints（docsRoot / packageDirs）两态行为、monorepo 子包归属、
 * 置信度与容错边界，以及返回体的整对象契约（字段名漂移必须被抓住）。
 *
 * 全部用例走注入式假 FS（不碰真磁盘），路径用正斜杠拼接以跨平台稳定。
 */
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CONFIG_EXTENSIONS,
  DOC_SCRIPT_NAMES,
  createNodeDetectFs,
  detectVitePressProject,
  parseVitepressScript,
  type DetectFs,
  type DetectResult,
} from './detect.ts';

/** 用内存表构造假 FS：键是正斜杠路径，值是文件内容或目录条目。 */
function fakeFs(
  files: Record<string, string> = {},
  dirs: Record<string, string[]> = {},
): DetectFs {
  return {
    async readFile(path: string): Promise<string | null> {
      const value = files[path];
      return value === undefined ? null : value;
    },
    async readDir(path: string): Promise<string[] | null> {
      const value = dirs[path];
      return value === undefined ? null : value;
    },
  };
}

/** 造一个 package.json 文本。 */
function pkgJson(value: Record<string, unknown>): string {
  return JSON.stringify(value);
}

/** DetectResult 的完整字段集（契约漂移护栏，按字典序）。 */
const RESULT_KEYS = [
  'confidence',
  'configPath',
  'docsRoot',
  'hasVitepress',
  'hintsUsed',
  'probed',
  'projectKind',
  'projectRoot',
  'signals',
];

describe('dsh-vitepress detect', () => {
  it('依赖信号命中 devDependencies 时判定为 VitePress 项目', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({
        'proj/package.json': pkgJson({
          devDependencies: { vitepress: '^1.6.4' },
        }),
      }),
    );

    expect(result.hasVitepress).toBe(true);
    expect(result.confidence).toBe('low');
    expect(result.docsRoot).toBe('docs');
    expect(result.signals.map((item) => item.kind)).toEqual(['dependency']);
  });

  it('依赖信号在 dependencies 与 peerDependencies 同样命中', async () => {
    for (const field of ['dependencies', 'peerDependencies']) {
      const result = await detectVitePressProject(
        'proj',
        fakeFs({
          'proj/package.json': pkgJson({ [field]: { vitepress: '1.6.4' } }),
        }),
      );
      expect(result.hasVitepress).toBe(true);
      expect(result.signals[0]?.detail).toContain(field);
    }
  });

  it('无 vitepress 依赖且无结构无脚本时判定为非项目', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({
        'proj/package.json': pkgJson({ dependencies: { vue: '^3.4.0' } }),
      }),
    );

    expect(result.hasVitepress).toBe(false);
    expect(result.confidence).toBe('none');
    expect(result.docsRoot).toBeNull();
    expect(result.configPath).toBeNull();
    // 语境信号仍会命中（Vue 依赖），但不影响 hasVitepress 判定。
    expect(result.projectKind).toBe('vue');
    expect(result.signals.every((item) => item.kind === 'context')).toBe(true);
  });

  it('结构信号在 docs/ 下命中四种配置扩展名', async () => {
    // 用导出的扩展名常量驱动，避免硬编码字符串与实现漂移。
    expect(CONFIG_EXTENSIONS).toEqual(['mts', 'ts', 'js', 'mjs']);
    for (const extension of CONFIG_EXTENSIONS) {
      const result = await detectVitePressProject(
        'proj',
        fakeFs({
          [`proj/docs/.vitepress/config.${extension}`]: 'export default {}',
        }),
      );
      expect(result.hasVitepress).toBe(true);
      expect(result.confidence).toBe('low');
      expect(result.projectRoot).toBe('.');
      expect(result.docsRoot).toBe('docs');
      expect(result.configPath).toBe(`docs/.vitepress/config.${extension}`);
    }
  });

  it('结构信号在项目根命中 .vitepress 时 docsRoot 为当前目录', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({ 'proj/.vitepress/config.mts': 'export default {}' }),
    );

    expect(result.hasVitepress).toBe(true);
    expect(result.docsRoot).toBe('.');
    expect(result.configPath).toBe('.vitepress/config.mts');
  });

  it('脚本信号反解 docs:dev 的文档目录', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({
        'proj/package.json': pkgJson({
          scripts: { 'docs:dev': 'vitepress dev website' },
        }),
      }),
    );

    expect(result.hasVitepress).toBe(true);
    expect(result.docsRoot).toBe('website');
    expect(result.signals[0]?.detail).toContain('docs:dev');
  });

  it('脚本信号覆盖 docs:dev / docs:build / docs:preview 三个脚本名', async () => {
    expect(DOC_SCRIPT_NAMES).toEqual([
      'docs:dev',
      'docs:build',
      'docs:preview',
    ]);
    for (const scriptName of DOC_SCRIPT_NAMES) {
      const result = await detectVitePressProject(
        'proj',
        fakeFs({
          'proj/package.json': pkgJson({
            scripts: { [scriptName]: 'vitepress build docs' },
          }),
        }),
      );
      expect(result.hasVitepress).toBe(true);
      expect(result.signals[0]?.detail).toContain(scriptName);
    }
  });

  it('脚本信号容忍 vitepress dev . 形态（docsRoot 为当前目录）', async () => {
    const parsed = parseVitepressScript('vitepress dev .');
    expect(parsed).toEqual({ command: 'dev', docsRoot: '.' });
  });

  it('脚本信号容忍 node_modules/.bin 前缀与 docs:preview', async () => {
    expect(
      parseVitepressScript('node_modules/.bin/vitepress preview docs'),
    ).toEqual({ command: 'preview', docsRoot: 'docs' });
    expect(parseVitepressScript('vitepress build docs')).toEqual({
      command: 'build',
      docsRoot: 'docs',
    });
  });

  it('脚本信号无目录参数时 docsRoot 为当前目录', async () => {
    expect(parseVitepressScript('vitepress dev')).toEqual({
      command: 'dev',
      docsRoot: '.',
    });
  });

  it('脚本信号跳过子命令后的选项，仍能反解目录', async () => {
    expect(parseVitepressScript('vitepress dev --port 5173 docs')).toEqual({
      command: 'dev',
      docsRoot: 'docs',
    });
    expect(parseVitepressScript('vitepress dev --host')).toEqual({
      command: 'dev',
      docsRoot: '.',
    });
  });

  it('脚本信号剥离目录参数上的引号', async () => {
    expect(parseVitepressScript('vitepress dev "my docs"')).toEqual({
      command: 'dev',
      docsRoot: 'my docs',
    });
  });

  it('非 VitePress 脚本不被误判', () => {
    expect(parseVitepressScript('vite build')).toBeNull();
    expect(parseVitepressScript('vitepress unknown docs')).toBeNull();
    expect(parseVitepressScript('vitepress')).toBeNull();
  });

  it('三路信号齐备时置信度为 high', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({
        'proj/package.json': pkgJson({
          devDependencies: { vitepress: '^1.6.4' },
          scripts: { 'docs:build': 'vitepress build docs' },
        }),
        'proj/docs/.vitepress/config.mts': 'export default {}',
      }),
    );

    expect(result.confidence).toBe('high');
    expect(result.signals.map((item) => item.kind)).toEqual([
      'dependency',
      'structure',
      'script',
    ]);
  });

  it('两路信号时置信度为 medium', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({
        'proj/package.json': pkgJson({
          devDependencies: { vitepress: '1.6.4' },
        }),
        'proj/docs/.vitepress/config.ts': 'export default {}',
      }),
    );

    expect(result.confidence).toBe('medium');
  });

  it('纯 TS 项目的语境信号为 other（无 vue 依赖、无 .vue 文件）', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs(
        {
          'proj/package.json': pkgJson({
            devDependencies: { vitepress: '1.6.4' },
          }),
        },
        { proj: ['package.json', 'README.md', 'src'] },
      ),
    );

    expect(result.projectKind).toBe('other');
    expect(result.signals.some((item) => item.kind === 'context')).toBe(false);
  });

  it('根目录浅层存在 .vue 文件时语境信号为 vue', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs(
        {
          'proj/package.json': pkgJson({
            devDependencies: { vitepress: '1.6.4' },
          }),
        },
        { proj: ['package.json', 'App.vue', 'Main.Vue'] },
      ),
    );

    expect(result.projectKind).toBe('vue');
    const contextSignal = result.signals.find(
      (item) => item.kind === 'context',
    );
    expect(contextSignal?.detail).toContain('App.vue');
  });

  it('hints.docsRoot 指定非默认目录时被额外探测', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({ 'proj/website/.vitepress/config.mjs': 'export default {}' }),
      { docsRoot: 'website' },
    );

    expect(result.hasVitepress).toBe(true);
    expect(result.docsRoot).toBe('website');
    expect(result.hintsUsed).toEqual(['docsRoot']);
    expect(result.probed).toContain('.|website');
  });

  it('hints.docsRoot 缺省时不会凭空命中非默认目录', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({ 'proj/website/.vitepress/config.mjs': 'export default {}' }),
    );

    expect(result.hasVitepress).toBe(false);
    expect(result.hintsUsed).toEqual([]);
    expect(result.probed).not.toContain('.|website');
  });

  it('hints.packageDirs 让 monorepo 子包被独立探测', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({
        'proj/packages/site/package.json': pkgJson({
          devDependencies: { vitepress: '^1.6.4' },
        }),
        'proj/packages/site/docs/.vitepress/config.ts': 'export default {}',
      }),
      { packageDirs: ['packages/site'] },
    );

    expect(result.hasVitepress).toBe(true);
    expect(result.projectRoot).toBe('packages/site');
    expect(result.docsRoot).toBe('docs');
    expect(result.hintsUsed).toEqual(['packageDirs']);
  });

  it('monorepo 子包仅命中依赖时 projectRoot 跟随该子包', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({
        'proj/packages/site/package.json': pkgJson({
          devDependencies: { vitepress: '^1.6.4' },
        }),
      }),
      { packageDirs: ['packages/site'] },
    );

    expect(result.hasVitepress).toBe(true);
    // docsRoot 语义是「相对 projectRoot」，两者必须成对指向子包。
    expect(result.projectRoot).toBe('packages/site');
    expect(result.docsRoot).toBe('docs');
    expect(result.signals[0]?.path).toBe('packages/site/package.json');
  });

  it('monorepo 子包仅命中脚本时 projectRoot 与信号路径跟随该子包', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({
        'proj/packages/site/package.json': pkgJson({
          scripts: { 'docs:dev': 'vitepress dev docs' },
        }),
      }),
      { packageDirs: ['packages/site'] },
    );

    expect(result.hasVitepress).toBe(true);
    expect(result.projectRoot).toBe('packages/site');
    expect(result.docsRoot).toBe('docs');
    expect(result.signals[0]?.kind).toBe('script');
    expect(result.signals[0]?.path).toBe('packages/site/package.json');
  });

  it('hints.packageDirs 超过 10 个时只探前 10 个', async () => {
    const dirs = Array.from({ length: 12 }, (_, index) => `pkg${index}`);
    const files: Record<string, string> = {};
    for (const dir of dirs) {
      files[`proj/${dir}/.vitepress/config.ts`] = 'export default {}';
    }
    // 第 11 个（索引 10）落在上限之外，不应被探测到。
    const result = await detectVitePressProject('proj', fakeFs(files), {
      packageDirs: dirs,
    });

    expect(result.projectRoot).toBe('pkg0');
    expect(result.probed).not.toContain('pkg10|docs');
  });

  it('package.json 损坏时降级为未命中而不抛错', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({ 'proj/package.json': '{ not json' }),
    );

    expect(result.hasVitepress).toBe(false);
    expect(result.confidence).toBe('none');
  });

  it('Windows 反斜杠路径同样被归一处理', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({ 'proj/docs/.vitepress/config.mts': 'export default {}' }),
      { docsRoot: 'docs\\' },
    );

    expect(result.hasVitepress).toBe(true);
    expect(result.docsRoot).toBe('docs');
  });

  it('返回体字段集稳定（卡4 数据契约，字段漂移必须被抓住）', async () => {
    const result = await detectVitePressProject(
      'proj',
      fakeFs({
        'proj/package.json': pkgJson({
          devDependencies: { vitepress: '1.6.4' },
          scripts: { 'docs:dev': 'vitepress dev docs' },
        }),
        'proj/docs/.vitepress/config.mts': 'export default {}',
      }),
    );

    expect(Object.keys(result).sort()).toEqual(RESULT_KEYS);
    const typed: DetectResult = result;
    expect(typed.signals.every((item) => isValidSignalShape(item))).toBe(true);
  });

  it('createNodeDetectFs 对缺失路径降级为 null 而不抛错', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-vitepress-fs-'));
    await mkdir(join(dir, 'docs'), { recursive: true });
    await writeFile(join(dir, 'package.json'), pkgJson({ name: 'x' }), 'utf8');

    const fs = createNodeDetectFs();
    // 正斜杠与反斜杠在 Node fs 下都可接受，这里统一用正斜杠。
    const slashed = dir.replace(/\\/g, '/');
    expect(await fs.readFile(`${slashed}/package.json`)).toContain('"name"');
    expect(await fs.readFile(`${slashed}/missing.json`)).toBeNull();
    expect(await fs.readDir(slashed)).toContain('docs');
    expect(await fs.readDir(`${slashed}/missing-dir`)).toBeNull();
  });

  it('createNodeDetectFs 可驱动真实磁盘上的检测', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-vitepress-detect-'));
    await mkdir(join(dir, 'docs', '.vitepress'), { recursive: true });
    await writeFile(
      join(dir, 'docs', '.vitepress', 'config.mts'),
      'export default {}',
      'utf8',
    );

    const result = await detectVitePressProject(
      dir.replace(/\\/g, '/'),
      createNodeDetectFs(),
    );

    expect(result.hasVitepress).toBe(true);
    expect(result.docsRoot).toBe('docs');
  });
});

/** 校验单条信号对象的字段集。 */
function isValidSignalShape(item: unknown): boolean {
  if (typeof item !== 'object' || item === null) return false;
  return Object.keys(item).sort().join(',') === 'detail,kind,path';
}
