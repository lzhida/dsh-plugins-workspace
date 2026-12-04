/**
 * README 收编：把项目根 `README.md` 变成站点首页的来源。
 *
 * 为什么不直接复制：README 往往已经有一级标题、徽章、相对图片路径与
 * 「安装 / 用法 / 贡献」这类章节。直接整篇塞进 `home` 布局会和 hero 标题
 * 重复、图片也会因为站点根变化而裂开。所以这里做三件事：
 *
 * 1. 剥掉原有 frontmatter（站点首页要自己写 `layout: home` 与 hero）；
 * 2. 剥掉开头的一级标题（hero.name 已经承担站点标题）；
 * 3. 扫出**相对路径**图片引用，作为告警返回——**不改写**（改写等于替用户
 *    猜 public 目录结构，猜错比不猜更糟）。
 *
 * 原文文件本身永不修改：README 是仓库门面，不是站点资产。
 *
 * @module dsh-vitepress/templates/readme
 */

/** 收编结果：内容 + 需要用户注意的相对图片告警。 */
export interface ReadmeHome {
  /** 生成的首页 markdown 全文。 */
  content: string;
  /** 相对图片告警（每条形如 `![](./x.png) 需要放到 <docsRoot>/public/ 下`）。 */
  warnings: string[];
}

/** 去掉文件开头的 frontmatter 块（只认第一个 `---` 块，与 nav.ts 口径一致）。 */
function stripFrontmatter(source: string): string {
  const text = source.replace(/^\uFEFF/, '');
  if (!text.startsWith('---')) return text;
  const end = text.indexOf('\n---', 3);
  if (end < 0) return text;
  const after = text.indexOf('\n', end + 1);
  return after < 0 ? '' : text.slice(after + 1);
}

/** 去掉正文开头的第一个一级标题（含紧随其后的空行）。 */
function stripFirstHeading(source: string): string {
  const lines = source.split('\n');
  let index = 0;
  while (index < lines.length && (lines[index] ?? '').trim() === '') index += 1;
  if (index >= lines.length) return source;
  const head = (lines[index] ?? '').trim();
  if (!head.startsWith('# ') || head.startsWith('## ')) return source;
  index += 1;
  while (index < lines.length && (lines[index] ?? '').trim() === '') index += 1;
  return lines.slice(index).join('\n');
}

/** 参考相对图片引用：`![alt](./img/a.png)` 这类站点根之外的路径。 */
const RELATIVE_IMAGE = /!\[[^\]]*\]\((?!https?:\/\/|\/|data:)([^)\s]+)/g;

/** 收编 README 文本为首页 markdown。 */
export function composeHomeFromReadme(
  readme: string,
  title: string,
  description?: string,
): ReadmeHome {
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const match of readme.matchAll(RELATIVE_IMAGE)) {
    const target = match[1];
    if (target === undefined || seen.has(target)) continue;
    seen.add(target);
    warnings.push(
      `README 里的相对图片 ${target} 在站点根下不可见：把它放到 public/ 下并改成 /${target.replace(/^\.\//, '')}，或保持原样。`,
    );
  }

  const tagline =
    description !== undefined && description.trim().length > 0
      ? description.trim()
      : '由 dsh-vitepress 从 README.md 收编，按需修改';
  const body = stripFirstHeading(stripFrontmatter(readme)).trim();

  const lines = [
    '---',
    'layout: home',
    '',
    'hero:',
    `  name: ${yamlScalar(title)}`,
    '  text: 项目文档',
    `  tagline: ${yamlScalar(tagline)}`,
    '  actions:',
    '    - theme: brand',
    '      text: 开始',
    '      link: /guide/',
    '---',
    '',
  ];
  if (body.length > 0) lines.push(body, '');
  return { content: lines.join('\n'), warnings };
}

/** YAML 标量：单引号包裹 + 内部单引号翻倍（与 pages.ts 同口径）。 */
function yamlScalar(value: string): string {
  const flat = value.replace(/\r?\n/g, ' ').trim();
  return `'${flat.replace(/'/g, "''")}'`;
}
