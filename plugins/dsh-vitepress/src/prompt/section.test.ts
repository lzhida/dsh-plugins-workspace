import { describe, expect, it, vi } from 'vitest';

import type { Context } from '@deepseek-ai/cordis';

import {
  SECTION_NAME,
  SECTION_ORDER,
  SECTION_TEXT,
  registerGuideSection,
} from './section.ts';

/**
 * 造一个带 systemPrompt 服务的 stub Context。
 *
 * service 走**直接属性**（不是 `ctx.get`）：插件已把 `systemPrompt` 写进
 * `inject`，实现侧直读 `ctx.systemPrompt`，stub 必须同形。
 */
function stubCtx(section: (input: unknown) => () => void): Context {
  return {
    systemPrompt: { section },
  } as unknown as Context;
}

describe('dsh-vitepress', () => {
  describe('registerGuideSection', () => {
    it('注册引导 section：唯一名 + 行为准则区排序 + 静态文本', () => {
      const calls: Array<{
        name: string;
        order: number;
        text: string;
        interpolate?: boolean;
      }> = [];
      const section = vi.fn((input: unknown) => {
        calls.push(
          input as {
            name: string;
            order: number;
            text: string;
            interpolate?: boolean;
          },
        );
        return () => {};
      });
      const warn = vi.fn();
      const ctx = stubCtx(section);

      const dispose = registerGuideSection(ctx, warn);

      expect(typeof dispose).toBe('function');
      expect(section).toHaveBeenCalledTimes(1);
      const input = calls[0];
      expect(input).toBeDefined();
      expect(input?.name).toBe(SECTION_NAME);
      expect(input?.order).toBe(SECTION_ORDER);
      expect(input?.text).toBe(SECTION_TEXT);
      // 正文含 `{{` 风险，必须显式关掉插值。
      expect(input?.interpolate).toBe(false);
      expect(warn).not.toHaveBeenCalled();
    });

    it('排序位落在行为准则区（团队策略之后、工具说明之前）', () => {
      // 700 介于 TEAM_POLICY(600) 与 TOOL_BASH(1000) 之间。
      expect(SECTION_ORDER).toBeGreaterThan(600);
      expect(SECTION_ORDER).toBeLessThan(1000);
    });

    it('引导文案带三重刹车（只在三条同时成立时提示一次）', () => {
      expect(SECTION_TEXT).toContain('三个条件同时成立');
      expect(SECTION_TEXT).toContain('尚未就建站询问过用户');
      expect(SECTION_TEXT).toContain('不要反复劝');
    });

    it('引导文案要求先读项目架构再选 init 参数', () => {
      expect(SECTION_TEXT).toContain('先读项目再选参数');
      expect(SECTION_TEXT).toContain('packageDirs');
      expect(SECTION_TEXT).toContain('不要默认「docs/ 就是文档目录」');
    });

    it('引导文案要求写作前先取 customContext', () => {
      expect(SECTION_TEXT).toContain('vitepress_project_list');
      expect(SECTION_TEXT).toContain('customContext');
      expect(SECTION_TEXT).toContain('读取失败要报错');
    });

    it('引导文案写明 layout 是 frontmatter 字段而非 site config 顶层项', () => {
      expect(SECTION_TEXT).toContain('页面 frontmatter 字段');
      expect(SECTION_TEXT).toContain('落地页');
      expect(SECTION_TEXT).toContain('不套默认样式');
      // 认知修正必须带上「写进 config 会静默无效」这句，否则 agent 还会去改配置。
      expect(SECTION_TEXT).toContain('会被静默忽略');
    });

    it('引导文案给出官方参考锚点清单', () => {
      for (const anchor of [
        'reference/site-config',
        'reference/frontmatter-config',
        'reference/default-theme-config',
        'reference/default-theme-home-page',
        'guide/i18n',
        'guide/routing',
      ]) {
        expect(SECTION_TEXT).toContain(anchor);
      }
    });

    it('引导文案不含知识索引正文（那是扩 3 的职责）', () => {
      // 只允许检索指引，不允许出现索引正文注入的表述。
      expect(SECTION_TEXT).not.toContain('llms.txt');
      expect(SECTION_TEXT).not.toContain('tokenBudget');
    });

    it('引导文案给出检索指引：先 search 再 read，索引是导航不是全文', () => {
      expect(SECTION_TEXT).toContain('vitepress_wiki_search');
      expect(SECTION_TEXT).toContain('vitepress_wiki_read');
      expect(SECTION_TEXT).toContain('导航');
      expect(SECTION_TEXT).not.toContain('llms.txt');
    });

    it('引导文案说明「改 md 不需要进程」', () => {
      expect(SECTION_TEXT).toContain('改配置才需要在线验证');
      expect(SECTION_TEXT).toContain('不需要任何进程');
    });

    it('systemPrompt 服务不可用时告警并返回 undefined（不抛错）', () => {
      const warn = vi.fn();
      const ctx = {} as unknown as Context;

      const dispose = registerGuideSection(ctx, warn);

      expect(dispose).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('systemPrompt');
    });

    it('section 注册抛错时告警并返回 undefined（不拖垮插件）', () => {
      const warn = vi.fn();
      const ctx = stubCtx(() => {
        throw new Error('duplicate section');
      });

      const dispose = registerGuideSection(ctx, warn);

      expect(dispose).toBeUndefined();
      expect(String(warn.mock.calls[0]?.[0])).toContain('duplicate section');
    });
  });
});
