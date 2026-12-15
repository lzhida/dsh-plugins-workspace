/**
 * 文档读取：把「相对 docsRoot 的路径」解析成**仍在 docsRoot 内**的绝对路径。
 *
 * ## 为什么单独一层
 *
 * 检索结果里的 path 会原样交给模型，模型再把 path 传回 `vitepress_wiki_read`。
 * 这条链路等价于「用户可控路径 → 读文件」，必须有一道独立于编译器的白名单：
 * 越界（含 `..`、绝对路径、符号链接逃逸）一律拒绝，不返回任何内容。
 *
 * @module dsh-vitepress/knowledge/reader
 */
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

/** 读取结果。 */
export type ResolveDocsPathResult =
  { ok: true; path: string } | { ok: false; reason: string };

/** 取真实路径；不存在时回退原路径（用 realpath 兜住符号链接）。 */
function realpathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * 解析文档路径。
 *
 * @param docsRoot 文档根绝对路径。
 * @param relativePath 相对路径（POSIX 或 Windows 分隔符均可）。
 * @returns 解析结果；越界时给出原因。
 */
export function resolveDocsPath(
  docsRoot: string,
  relativePath: string,
): ResolveDocsPathResult {
  if (relativePath.trim() === '') {
    return { ok: false, reason: 'path 不能为空。' };
  }
  if (isAbsolute(relativePath)) {
    return { ok: false, reason: 'path 必须是相对 docsRoot 的路径。' };
  }
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.split('/').includes('..')) {
    return { ok: false, reason: 'path 含越界片段（..）。' };
  }
  const root = realpathOrSelf(resolve(docsRoot));
  // 相对路径统一用 POSIX 分隔符喂给 resolve：Node 在 Windows 上也会把 '/'
  // 归一化成 '\'，而在 POSIX 上保留 '/' 才是正确语义（早前把 '/' 硬换成 '\'
  // 会让 Linux 下 `guide/index.md` 变成单个文件名，读取必然 ENOENT）。
  const candidate = resolve(root, normalized);
  const rel = relative(root, candidate);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    return { ok: false, reason: 'path 解析后不在 docsRoot 内。' };
  }
  // 目标本身若是符号链接，再核一次真实位置。
  const real = realpathOrSelf(candidate);
  const realRel = relative(root, real);
  if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) {
    return { ok: false, reason: 'path 解析后不在 docsRoot 内。' };
  }
  return { ok: true, path: candidate };
}
