/**
 * 知识检索：按关键词给索引条目打分。
 *
 * ## 为什么是纯关键词打分
 *
 * 扩 3 明确不做向量检索、RRF、嵌入与模型摘要——那要引入依赖、要联网、
 * 还要把用户文档送进模型。纯关键词打分零依赖、可单测、行为可预期，
 * 对「用户知道大概关键词」这种检索场景够用。
 *
 * @module dsh-vitepress/knowledge/search
 */
import type { KnowledgeEntry, KnowledgeIndex } from './types.ts';

/** 一条检索结果。 */
export interface KnowledgeHit {
  /** 命中的条目。 */
  entry: KnowledgeEntry;
  /** 相关度（越大越相关）。 */
  score: number;
  /** 相关片段：命中词所在的上下文（不超过片段长度上限）。 */
  snippet: string;
}

/** 片段最大长度（字符）。 */
export const SNIPPET_MAX_LENGTH = 240;

/** 把查询拆成词（中文按 2 字窗口，英文按词）。 */
export function tokenizeQuery(query: string): string[] {
  const tokens: string[] = [];
  const normalized = query.trim().toLowerCase();
  if (normalized === '') return tokens;
  for (const part of normalized.split(/[\s,，。.;；:：!！?？()（）]+/u)) {
    if (part === '') continue;
    tokens.push(part);
    if (/^[\u4e00-\u9fa5]+$/u.test(part) && part.length > 2) {
      for (let i = 0; i + 2 <= part.length; i += 1) {
        tokens.push(part.slice(i, i + 2));
      }
    }
  }
  return [...new Set(tokens)];
}

/** 给单条目打分。 */
export function scoreEntry(entry: KnowledgeEntry, tokens: string[]): number {
  if (tokens.length === 0) return 0;
  const title = entry.title.toLowerCase();
  const description = entry.description.toLowerCase();
  const headings = entry.headings.join(' ').toLowerCase();
  const keywords = entry.keywords.join(' ').toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (title.includes(token)) score += 4;
    if (headings.includes(token)) score += 3;
    if (keywords.includes(token)) score += 2;
    if (description.includes(token)) score += 1;
  }
  return score;
}

/** 截取命中词附近的片段。 */
export function buildSnippet(entry: KnowledgeEntry, tokens: string[]): string {
  const haystack = `${entry.description} ${entry.headings.join(' ')}`;
  const lower = haystack.toLowerCase();
  for (const token of tokens) {
    const at = lower.indexOf(token);
    if (at < 0) continue;
    const start = Math.max(0, at - 60);
    const slice = haystack.slice(start, start + SNIPPET_MAX_LENGTH).trim();
    return slice === '' ? haystack.slice(0, SNIPPET_MAX_LENGTH) : slice;
  }
  return entry.description.slice(0, SNIPPET_MAX_LENGTH);
}

/**
 * 检索索引。
 *
 * 同分时按 path 升序，保证结果顺序稳定（不随文件系统顺序漂移）。
 *
 * @param index 索引快照。
 * @param query 查询串。
 * @param topK 返回条数（缺省 5）。
 * @returns 命中列表（按相关度降序）。
 */
export function searchKnowledge(
  index: KnowledgeIndex,
  query: string,
  topK = 5,
): KnowledgeHit[] {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return [];
  const hits: KnowledgeHit[] = [];
  for (const entry of index.entries) {
    const score = scoreEntry(entry, tokens);
    if (score <= 0) continue;
    hits.push({ entry, score, snippet: buildSnippet(entry, tokens) });
  }
  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.entry.path < b.entry.path
      ? -1
      : a.entry.path > b.entry.path
        ? 1
        : 0;
  });
  return hits.slice(0, Math.max(1, topK));
}
