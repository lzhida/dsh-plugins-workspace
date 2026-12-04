/**
 * `llms.txt` 导出：把知识索引写成给模型/爬虫读的纯文本入口。
 *
 * ## 两个文件
 *
 * - `llms.txt`：H1 + 摘要 blockquote + 按目录分组的链接清单（短）；
 * - `llms-full.txt`：每页正文拼接（长）。
 *
 * ## 纪律
 *
 * - **只在 `knowledge.enabled` 且 `knowledge.exportEnabled` 同时为真时**才产出；
 * - 用户已有同名文件默认**不覆盖**（由调用方在写盘前判定）；
 * - 写盘路径必须落在 docsRoot 内（调用方用 resolveDocsPath 兜一道）。
 *
 * @module dsh-vitepress/knowledge/llms
 */
import type { KnowledgeEntry, KnowledgeIndex } from './types.ts';

/** 按目录分组（顶层目录为组名，根级页面归「概览」）。 */
export function groupEntries(
  entries: KnowledgeEntry[],
): Array<{ group: string; items: KnowledgeEntry[] }> {
  const groups = new Map<string, KnowledgeEntry[]>();
  for (const entry of entries) {
    const slash = entry.path.indexOf('/');
    const group = slash < 0 ? '概览' : entry.path.slice(0, slash);
    const bucket = groups.get(group);
    if (bucket === undefined) groups.set(group, [entry]);
    else bucket.push(entry);
  }
  return [...groups.entries()]
    .map(([group, items]) => ({
      group,
      items: items.sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      ),
    }))
    .sort((a, b) => (a.group < b.group ? -1 : a.group > b.group ? 1 : 0));
}

/**
 * 生成 `llms.txt` 内容。
 *
 * @param index 索引快照。
 * @param title 站点标题。
 * @returns 文本内容。
 */
export function buildLlmsTxt(index: KnowledgeIndex, title = '文档'): string {
  const lines: string[] = [`# ${title}`, ''];
  if (index.entries.length === 0) {
    lines.push('> 暂无文档条目。', '');
    return lines.join('\n');
  }
  const first = index.entries[0];
  lines.push(
    `> ${first?.description ?? '本项目的文档索引，供模型按需检索。'}`,
    '',
  );
  for (const group of groupEntries(index.entries)) {
    lines.push(`## ${group.group}`, '');
    for (const entry of group.items) {
      const summary = entry.description === '' ? '' : ` — ${entry.description}`;
      lines.push(`- [${entry.title}](${entry.path})${summary}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * 生成 `llms-full.txt` 内容（全量页拼接）。
 *
 * @param index 索引快照。
 * @param readPage 读取某页正文的函数（path → 正文）。
 * @returns 文本内容。
 */
export function buildLlmsFullTxt(
  index: KnowledgeIndex,
  readPage: (path: string) => string,
): string {
  const lines: string[] = ['# 全量文档', ''];
  for (const entry of index.entries) {
    lines.push(`## ${entry.title}`, '', `路径：${entry.path}`, '');
    let body: string;
    try {
      body = readPage(entry.path);
    } catch {
      body = '（读取失败）';
    }
    lines.push(body.trim(), '');
  }
  return lines.join('\n');
}
