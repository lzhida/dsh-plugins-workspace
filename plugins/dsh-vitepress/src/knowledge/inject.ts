/**
 * 知识索引的上下文注入渲染。
 *
 * ## 为什么要单独渲染
 *
 * 注入文本进的是**每一轮对话**的上下文，必须有上限（`knowledge.tokenBudget`，
 * 缺省 1200）。因此渲染函数自己负责挑条目、算预算、裁剪——而不是把整份索引
 * 交给宿主再截断（那样截断点不可控，会把某条目的后半句砍掉）。
 *
 * ## 裁剪顺序
 *
 * 1. 最近更新的条目优先（`updatedAt` 降序）；
 * 2. 同组内按 path 升序稳定排列；
 * 3. 超出预算的条目直接丢弃（不截半句）。
 *
 * @module dsh-vitepress/knowledge/inject
 */
import type { KnowledgeIndex } from './types.ts';

/** 默认注入预算（token）。 */
export const DEFAULT_TOKEN_BUDGET = 1200;

/** 粗略 token 估算：中文约 1 字 1 token，英文约 4 字符 1 token。 */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const char of text) {
    tokens += /[\u4e00-\u9fa5]/.test(char) ? 1 : 0.25;
  }
  return Math.ceil(tokens);
}

/**
 * 渲染知识索引注入文本。
 *
 * @param index 索引快照。
 * @param tokenBudget 预算（token），缺省 1200。
 * @returns 注入文本；索引为空时返回空字符串。
 */
export function renderKnowledgeInjection(
  index: KnowledgeIndex,
  tokenBudget: number = DEFAULT_TOKEN_BUDGET,
): string {
  if (index.entries.length === 0) return '';
  const budget =
    Number.isFinite(tokenBudget) && tokenBudget > 0
      ? tokenBudget
      : DEFAULT_TOKEN_BUDGET;
  const header = '## 项目文档索引（vitepress 知识桥接）';
  const ordered = [...index.entries].sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) {
      return a.updatedAt < b.updatedAt ? 1 : -1;
    }
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  const lines: string[] = [header];
  let used = estimateTokens(header);
  for (const entry of ordered) {
    const line = `- ${entry.title}（${entry.path}）：${entry.description}`;
    const cost = estimateTokens(line);
    if (used + cost > budget) continue;
    lines.push(line);
    used += cost;
  }
  if (lines.length === 1) return '';
  lines.push('');
  lines.push(
    '需要细节时用 `vitepress_wiki_search` 检索，用 `vitepress_wiki_read` 读全文；索引只是导航。',
  );
  return lines.join('\n');
}
