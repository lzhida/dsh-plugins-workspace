/**
 * 构建闸门纯逻辑的契约测试：预检、输出解析、clean 目标解析。
 *
 * 全部用注入的文件访问面，**不碰真实磁盘**——预检逻辑只认源码文本，
 * 测试必须能构造出「配置长什么样」的任意形态。
 */
import { describe, expect, it } from 'vitest';

import {
  analyzeConfigSource,
  analyzeHomeSource,
  BUILD_FAILURE_CAUSES,
  parseBuildOutput,
  parseCleanTarget,
  resolveCleanPaths,
  resolveConfigPath,
  runPreflight,
  stripAnsi,
  type PreflightDeps,
} from './build.ts';

const ROOT = 'E:\\repo\\site';

describe('dsh-vitepress', () => {
  describe('analyzeConfigSource', () => {
    it('base 缺少首尾斜杠时告警', () => {
      const warnings = analyzeConfigSource("export default { base: 'docs' }");
      expect(warnings.some((w) => w.includes('base'))).toBe(true);
    });

    it('base 首尾都有斜杠时不告警', () => {
      const warnings = analyzeConfigSource(
        "export default { base: '/docs/', favicon: '/f.ico', lang: 'zh-CN' }",
      );
      expect(warnings).toEqual([]);
    });

    it('缺 favicon / head 时告警', () => {
      const warnings = analyzeConfigSource(
        "export default { base: '/docs/', lang: 'zh-CN' }",
      );
      expect(warnings.some((w) => w.includes('favicon'))).toBe(true);
    });

    it('缺 lang / locales 时告警', () => {
      const warnings = analyzeConfigSource(
        "export default { base: '/docs/', favicon: '/f.ico' }",
      );
      expect(warnings.some((w) => w.includes('lang'))).toBe(true);
    });

    it('注释里的关键字不触发告警', () => {
      const warnings = analyzeConfigSource(
        [
          'export default {',
          "  // base: 'no-slash'",
          "  /* favicon: '/x.ico' */",
          "  base: '/docs/',",
          "  favicon: '/f.ico',",
          "  lang: 'zh-CN',",
          '}',
        ].join('\n'),
      );
      expect(warnings).toEqual([]);
    });
  });

  describe('analyzeHomeSource', () => {
    it('home 布局缺 hero 时告警', () => {
      const warnings = analyzeHomeSource(
        '---\nlayout: home\ntitle: Hi\n---\n\n正文',
      );
      expect(warnings.some((w) => w.includes('hero'))).toBe(true);
    });

    it('home 布局带 hero 时不告警', () => {
      const warnings = analyzeHomeSource(
        '---\nlayout: home\nhero:\n  name: Hi\n---\n\n正文',
      );
      expect(warnings).toEqual([]);
    });

    it('非 home 布局不告警', () => {
      expect(analyzeHomeSource('---\nlayout: doc\n---\n\n正文')).toEqual([]);
    });

    it('没有 frontmatter 时不告警', () => {
      expect(analyzeHomeSource('# 标题\n\n正文')).toEqual([]);
    });
  });

  describe('stripAnsi', () => {
    it('去掉颜色控制码', () => {
      expect(stripAnsi('\u001B[31m红色\u001B[39m')).toBe('红色');
    });
  });

  describe('parseBuildOutput', () => {
    it('解析 dead link 区块与条目，标题不计入', () => {
      const parsed = parseBuildOutput(
        [
          'Dead links found:',
          '  - guide/intro.md -> /guide/missing',
          '  - guide/other.md -> /nowhere',
        ].join('\n'),
        '',
      );
      // 区块标题不是死链，只应收集两条实际条目。
      expect(parsed.deadLinks).toHaveLength(2);
      expect(parsed.deadLinks.some((d) => d.includes('intro.md'))).toBe(true);
      expect(parsed.deadLinks.some((d) => d.includes('Dead links'))).toBe(
        false,
      );
    });

    it('收集不带箭头的死链条目', () => {
      const parsed = parseBuildOutput(
        ['Dead links found:', '  - guide/broken.md', '  * /nowhere'].join('\n'),
        '',
      );
      expect(parsed.deadLinks).toHaveLength(2);
      expect(parsed.deadLinks).toContain('guide/broken.md');
      expect(parsed.deadLinks).toContain('/nowhere');
    });

    it('识别 VitePress 1.x 的 `(!) Found dead link X in file Y` 行', () => {
      // 真机 e2e 抓到的实际输出（v1.6.4）：死链逐条以 `(!)` 开头，
      // 若不单独识别会被 warning 规则抢走，deadLinks 永远为空。
      const parsed = parseBuildOutput(
        '',
        [
          '(!) Found dead link ./definitely-missing-page in file broken.md',
          '[vitepress] 1 dead link(s) found.',
        ].join('\n'),
      );
      expect(parsed.deadLinks).toEqual([
        'broken.md -> ./definitely-missing-page',
      ]);
      expect(parsed.warnings.some((w) => w.includes('Found dead link'))).toBe(
        false,
      );
    });

    it('空行结束死链区块，后续普通行不再被收集为死链', () => {
      const parsed = parseBuildOutput(
        [
          'Dead links found:',
          '  - guide/intro.md -> /missing',
          '',
          '- this is unrelated',
        ].join('\n'),
        '',
      );
      expect(parsed.deadLinks).toEqual(['guide/intro.md -> /missing']);
    });

    it('解析 warning 行', () => {
      const parsed = parseBuildOutput('(!) some warning here', '');
      expect(parsed.warnings.some((w) => w.includes('some warning'))).toBe(
        true,
      );
    });

    it('解析 error 行', () => {
      const parsed = parseBuildOutput('', 'error: failed to resolve import');
      expect(parsed.errors.some((e) => e.includes('failed to resolve'))).toBe(
        true,
      );
    });

    it('保留 stderr 尾部摘要', () => {
      const parsed = parseBuildOutput('', 'boom');
      expect(parsed.stderrTail).toContain('boom');
    });

    it('剥离 ANSI 后再匹配 dead link', () => {
      const parsed = parseBuildOutput(
        '\u001B[31mDead links found:\u001B[39m\n  - a.md -> /b',
        '',
      );
      expect(parsed.deadLinks.some((d) => d.includes('a.md'))).toBe(true);
    });
  });

  describe('BUILD_FAILURE_CAUSES', () => {
    it('覆盖版本、配置、资源、依赖四类常见原因', () => {
      expect(BUILD_FAILURE_CAUSES).toHaveLength(4);
      expect(BUILD_FAILURE_CAUSES.join('\n')).toContain('版本');
      expect(BUILD_FAILURE_CAUSES.join('\n')).toContain('配置');
      expect(BUILD_FAILURE_CAUSES.join('\n')).toContain('资源');
      expect(BUILD_FAILURE_CAUSES.join('\n')).toContain('依赖');
    });
  });

  describe('parseCleanTarget', () => {
    it('缺省是 all', () => {
      expect(parseCleanTarget(undefined)).toEqual({ ok: true, target: 'all' });
    });

    it('接受 dist / cache / all', () => {
      expect(parseCleanTarget('dist')).toEqual({ ok: true, target: 'dist' });
      expect(parseCleanTarget('cache')).toEqual({ ok: true, target: 'cache' });
      expect(parseCleanTarget('all')).toEqual({ ok: true, target: 'all' });
    });

    it('接受 .vitepress/dist 形态', () => {
      expect(parseCleanTarget('.vitepress/dist')).toEqual({
        ok: true,
        target: 'dist',
      });
    });

    it('绝对路径被判越界', () => {
      const parsed = parseCleanTarget('E:\\other\\dist');
      expect(parsed.ok).toBe(false);
      expect(parsed.ok === false && parsed.message).toContain('越界');
    });

    it('.. 路径被判越界', () => {
      const parsed = parseCleanTarget('../dist');
      expect(parsed.ok).toBe(false);
      expect(parsed.ok === false && parsed.message).toContain('越界');
    });

    it('其他名字只允许三个枚举值', () => {
      const parsed = parseCleanTarget('build');
      expect(parsed.ok).toBe(false);
      expect(parsed.ok === false && parsed.message).toContain(
        'dist / cache / all',
      );
    });
  });

  describe('resolveCleanPaths', () => {
    it('all 返回 dist 与 cache 两个目标', () => {
      const resolved = resolveCleanPaths(ROOT, 'docs', 'all');
      expect(resolved.paths).toHaveLength(2);
      expect(resolved.paths[0]).toContain('.vitepress');
    });

    it('dist 只返回 dist 一个目标', () => {
      const resolved = resolveCleanPaths(ROOT, 'docs', 'dist');
      expect(resolved.paths).toHaveLength(1);
      expect(resolved.paths[0]).toContain('dist');
    });

    it('root 必须是绝对路径', () => {
      expect(() => resolveCleanPaths('relative/root', 'docs', 'all')).toThrow(
        /绝对路径/,
      );
    });

    it('docsRoot 越界时拒绝', () => {
      expect(() => resolveCleanPaths(ROOT, '../outside', 'all')).toThrow(
        /越界/,
      );
    });

    it('docsRoot 为绝对路径时拒绝', () => {
      expect(() => resolveCleanPaths(ROOT, 'E:\\elsewhere', 'all')).toThrow(
        /越界/,
      );
    });
  });

  describe('resolveConfigPath', () => {
    it('按优先级找到真实存在的配置', async () => {
      const path = await resolveConfigPath(ROOT, 'docs', {
        exists: async (p) => p.endsWith('config.ts'),
      });
      expect(path).toContain('config.ts');
    });

    it('都不存在时回落到默认 config.mts 路径', async () => {
      const path = await resolveConfigPath(ROOT, 'docs', {
        exists: async () => false,
      });
      expect(path).toContain('config.mts');
    });
  });

  describe('runPreflight', () => {
    /** 构造一套注入式文件访问面。 */
    function deps(overrides: Partial<PreflightDeps> = {}): PreflightDeps {
      return {
        readText: async () => {
          throw new Error('missing');
        },
        exists: async () => false,
        listMarkdown: async () => [],
        ...overrides,
      };
    }

    it('配置缺失时报告一条告警', async () => {
      const findings = await runPreflight(
        ROOT,
        'docs',
        `${ROOT}\\docs\\.vitepress\\config.mts`,
        deps(),
      );
      expect(findings.some((f) => f.code === 'config-missing')).toBe(true);
    });

    it('多页但没有 sidebar 时告警', async () => {
      const findings = await runPreflight(
        ROOT,
        'docs',
        `${ROOT}\\docs\\.vitepress\\config.mts`,
        deps({
          readText: async () =>
            "export default { base: '/docs/', favicon: '/f.ico', lang: 'zh-CN' }",
          listMarkdown: async () => ['a.md', 'b.md'],
        }),
      );
      expect(findings.some((f) => f.code === 'sidebar')).toBe(true);
    });

    it('声明了 sidebar 时不告警', async () => {
      const findings = await runPreflight(
        ROOT,
        'docs',
        `${ROOT}\\docs\\.vitepress\\config.mts`,
        deps({
          readText: async () =>
            "export default { base: '/docs/', favicon: '/f.ico', lang: 'zh-CN', themeConfig: { sidebar: [] } }",
          listMarkdown: async () => ['a.md', 'b.md'],
        }),
      );
      expect(findings.some((f) => f.code === 'sidebar')).toBe(false);
    });

    it('发现部署配置时提示核对 base', async () => {
      const findings = await runPreflight(
        ROOT,
        'docs',
        `${ROOT}\\docs\\.vitepress\\config.mts`,
        deps({
          exists: async (p) => p.endsWith('vercel.json'),
        }),
      );
      expect(findings.some((f) => f.code === 'deploy-config')).toBe(true);
    });

    it('首页 home 布局缺 hero 时告警', async () => {
      const findings = await runPreflight(
        ROOT,
        'docs',
        `${ROOT}\\docs\\.vitepress\\config.mts`,
        deps({
          readText: async (p) =>
            p.endsWith('index.md')
              ? '---\nlayout: home\n---\n'
              : "export default { base: '/docs/', favicon: '/f.ico', lang: 'zh-CN' }",
        }),
      );
      expect(findings.some((f) => f.code === 'home-hero')).toBe(true);
    });

    it('预检永不抛错阻断构建', async () => {
      await expect(
        runPreflight(
          ROOT,
          'docs',
          `${ROOT}\\docs\\.vitepress\\config.mts`,
          deps({
            readText: async () => {
              throw new Error('boom');
            },
            exists: async () => {
              throw new Error('boom');
            },
            listMarkdown: async () => {
              throw new Error('boom');
            },
          }),
        ),
      ).resolves.toBeInstanceOf(Array);
    });
  });
});
