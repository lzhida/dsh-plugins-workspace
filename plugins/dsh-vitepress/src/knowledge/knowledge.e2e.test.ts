/**
 * 知识桥接端到端：真实目录 → 编译索引 → 渲染注入 → 被 systemPrompt 捕获。
 *
 * 这一组用例刻意不造假 fs：先在临时目录里真的写两份 Markdown，再用生产用的
 * node fs 编译索引，最后用桩子截获 `systemPrompt.context` 注册的 text provider，
 * 断言「文档 → 索引 → 注入文本」整条链真的通。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';

import { compileKnowledgeIndex, createNodeKnowledgeFs } from './compiler.ts';
import { registerKnowledgeContext } from './context.ts';
import { renderKnowledgeInjection } from './inject.ts';

describe('dsh-vitepress 知识桥接端到端', () => {
  it('真实目录编译索引后，注入文本带标题与相对路径', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-vitepress-e2e-'));
    try {
      await mkdir(join(root, 'guide'), { recursive: true });
      await writeFile(
        join(root, 'guide', 'start.md'),
        '---\ntitle: 入门\ndescription: 从零跑通\n---\n# 入门\n\n## 准备环境\n\n正文。\n',
        'utf8',
      );
      await writeFile(join(root, 'index.md'), '# 首页\n\n首页说明。\n', 'utf8');

      const index = await compileKnowledgeIndex({
        docsRoot: root,
        fs: createNodeKnowledgeFs(),
      });
      expect(index.entries.map((entry) => entry.path)).toEqual([
        'guide/start.md',
        'index.md',
      ]);

      const injected = renderKnowledgeInjection(index, 1200);
      expect(injected).toContain('入门');
      expect(injected).toContain('guide/start.md');

      // 注入侧：桩子截获 systemPrompt.context 注册的 text provider
      let captured: (() => string) | null = null;
      const ctx = {
        systemPrompt: {
          context(options: { text: () => string }) {
            captured = options.text;
            return () => {};
          },
        },
      } as unknown as Context;
      registerKnowledgeContext(ctx, {
        warn: vi.fn(),
        listUnits: async () =>
          [
            {
              workspaceId: 'ws-a',
              knowledge: {
                enabled: true,
                exportEnabled: false,
                tokenBudget: 1200,
              },
            },
          ] as never,
        knowledge: { renderInjection: async () => injected },
      });

      await vi.waitFor(() => {
        expect(captured?.()).toContain('guide/start.md');
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('空索引贡献空文本', async () => {
    const index = await compileKnowledgeIndex({
      docsRoot: await mkdtemp(join(tmpdir(), 'dsh-vitepress-e2e-empty-')),
      fs: createNodeKnowledgeFs(),
    });
    expect(index.entries).toEqual([]);
    expect(renderKnowledgeInjection(index, 1200)).toBe('');
  });
});
