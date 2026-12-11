/**
 * `llms.txt` / `llms-full.txt` 生成单测（扩 3 · 清单 [7]）。
 *
 * 断言 llmstxt.org 约定的三件套：H1 标题、blockquote 摘要、按目录分组的链接清单；
 * 以及分组规则（根级页归「概览」）与全量文本的拼接/失败兜底。
 */
import { describe, expect, it } from 'vitest';

import { buildLlmsFullTxt, buildLlmsTxt, groupEntries } from './llms.ts';
import type { KnowledgeEntry, KnowledgeIndex } from './types.ts';

/** 造一条索引条目。 */
function entry(path: string, title: string, description = ''): KnowledgeEntry {
  return {
    path,
    title,
    description,
    headings: [],
    keywords: [],
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

const INDEX: KnowledgeIndex = {
  scannedAt: '2026-12-04T00:00:00.000Z',
  entries: [
    entry('index.md', '首页', '项目文档总览'),
    entry('guide/start.md', '快速开始', '五分钟起步'),
    entry('api/ref.md', 'API 参考', '接口说明'),
  ],
};

describe('dsh-vitepress llms.txt 导出', () => {
  it('按目录分组：根级归「概览」，组内与组间均升序', () => {
    const groups = groupEntries([...INDEX.entries].reverse());
    expect(groups.map((group) => group.group)).toEqual([
      'api',
      'guide',
      '概览',
    ]);
    const overview = groups.find((group) => group.group === '概览');
    expect(overview?.items.map((item) => item.path)).toEqual(['index.md']);
  });

  it('llms.txt 含 H1、blockquote 摘要与分组链接', () => {
    const text = buildLlmsTxt(INDEX, '我的项目');
    expect(text.startsWith('# 我的项目')).toBe(true);
    expect(text).toContain('> ');
    expect(text).toContain('## guide');
    expect(text).toContain('## api');
    expect(text).toContain('- [快速开始](guide/start.md) — 五分钟起步');
  });

  it('空索引导出「暂无文档条目」', () => {
    const text = buildLlmsTxt({ entries: [], scannedAt: '' }, '空站');
    expect(text).toContain('# 空站');
    expect(text).toContain('> 暂无文档条目。');
  });

  it('llms-full.txt 拼接正文，读取失败时兜底', () => {
    const text = buildLlmsFullTxt(INDEX, (path) => {
      if (path === 'api/ref.md') throw new Error('读取失败');
      return `正文：${path}`;
    });
    expect(text).toContain('# 全量文档');
    expect(text).toContain('## 快速开始');
    expect(text).toContain('路径：guide/start.md');
    expect(text).toContain('正文：guide/start.md');
    expect(text).toContain('（读取失败）');
  });
});
