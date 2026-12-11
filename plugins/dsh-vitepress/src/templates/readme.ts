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
 * 正文首个非标题段落当 hero 标语（摘要）；没有段落才回落调用方给的描述。
 *
 * 原文文件本身永不修改：README 是仓库门面，不是站点资产。
 *
 * @module dsh-vitepress/templates/readme
 */
import { yamlPlainScalar, yamlScalar } from './yaml.ts';
import { type ScaffoldSection, resolveHomeLinks } from './pages.ts';

/** 收编结果：内容 + 需要用户注意的相对图片告警。 */
export interface ReadmeHome {
  /** 生成的首页 markdown 全文。 */
  content: string;
  /** 相对图片告警（每条形如 `![](./x.png) 需要放到 <docsRoot>/public/ 下`）。 */
  warnings: string[];
}

/** frontmatter 里的键行（`key: value`）；用来判断一段是不是 YAML。 */
const YAML_KEY_LINE = /^[A-Za-z0-9_.-]+\s*:/;

/**
 * 去掉文件开头的 frontmatter 块。
 *
 * 行级解析，两个硬约束：
 * - 闭合的 `---` 必须独立成行，正文里的分隔线不算；
 * - 候选块不是 YAML 形态（正文里恰好有 `---`）→ 整篇当正文，**绝不吞内容**；
 * - 没有闭合的 `---` → 整篇当正文（原来会把正文清空）。
 */
function stripFrontmatter(source: string): string {
  const text = source.replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  if ((lines[0] ?? '').trim() !== '---') return text;
  for (let index = 1; index < lines.length; index += 1) {
    if ((lines[index] ?? '').trim() !== '---') continue;
    const block = lines.slice(1, index);
    const looksLikeYaml = block.every(
      (line) =>
        line.trim().length === 0 ||
        line.trim().startsWith('#') ||
        YAML_KEY_LINE.test(line),
    );
    if (!looksLikeYaml) return text;
    return lines.slice(index + 1).join('\n');
  }
  return text;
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

/**
 * 取正文首个「像说明文字」的段落（当 hero 标语）。
 *
 * 跳过标题、徽章图片、引用、表格、分隔线、代码围栏与 HTML 注释——这些不是
 * 摘要。找不到就返回 undefined，由调用方回落。
 */
function firstParagraph(source: string): string | undefined {
  const lines = source.split(/\r?\n/);
  let index = 0;
  while (index < lines.length) {
    const line = (lines[index] ?? '').trim();
    if (line.length === 0) {
      index += 1;
      continue;
    }
    const skip =
      line.startsWith('#') ||
      line.startsWith('![') ||
      line.startsWith('[') ||
      line.startsWith('>') ||
      line.startsWith('```') ||
      line.startsWith('~~~') ||
      line.startsWith('|') ||
      line.startsWith('<!--') ||
      line.startsWith('---') ||
      line.startsWith('***');
    if (skip) {
      index += 1;
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = (lines[index] ?? '').trim();
      if (current.length === 0) break;
      paragraph.push(current);
      index += 1;
    }
    const text = paragraph.join(' ').trim();
    if (text.length > 0) return text;
  }
  return undefined;
}

/** 参考相对图片引用（Markdown 图片语法）：`![alt](./img/a.png)`。 */
const RELATIVE_IMAGE = /!\[[^\]]*\]\(([^)\n]+)\)/g;

/** 参考相对图片引用（HTML 图片语法）：`<img src="./img/a.png">`。 */
const RELATIVE_HTML_IMAGE = /<img[^>]+src\s*=\s*["']([^"']+)["']/gi;

/** 是否站外/绝对路径（不需要告警）。 */
function isExternalImage(target: string): boolean {
  return (
    /^(https?:)?\/\//i.test(target) ||
    target.startsWith('/') ||
    target.startsWith('data:') ||
    target.startsWith('#')
  );
}

/** 取 Markdown 图片目标（去掉可选的 title 与尖括号写法）。 */
function imageTarget(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('<') && value.endsWith('>'))
    return value.slice(1, -1).trim();
  const space = value.search(/\s/);
  return space < 0 ? value : value.slice(0, space);
}

/** 收编 README 文本为首页 markdown。 */
export function composeHomeFromReadme(
  readme: string,
  title: string,
  description?: string,
  sections?: readonly ScaffoldSection[],
): ReadmeHome {
  const warnings: string[] = [];
  const seen = new Set<string>();
  const warn = (raw: string): void => {
    const target = imageTarget(raw);
    if (target.length === 0 || isExternalImage(target)) return;
    if (seen.has(target)) return;
    seen.add(target);
    warnings.push(
      `README 里的相对图片 ${target} 在站点根下不可见：把它放到 public/ 下并改成 /${target.replace(/^\.\//, '')}，或保持原样。`,
    );
  };
  for (const match of readme.matchAll(RELATIVE_IMAGE)) {
    if (match[1] !== undefined) warn(match[1]);
  }
  for (const match of readme.matchAll(RELATIVE_HTML_IMAGE)) {
    if (match[1] !== undefined) warn(match[1]);
  }

  const body = stripFirstHeading(stripFrontmatter(readme)).trim();
  const tagline =
    firstParagraph(body) ??
    (description !== undefined && description.trim().length > 0
      ? description.trim()
      : undefined) ??
    '由 dsh-vitepress 从 README.md 收编，按需修改';

  const links = sections === undefined ? {} : resolveHomeLinks(sections);
  const lines = [
    '---',
    'layout: home',
    '',
    'hero:',
    `  name: ${yamlScalar(title)}`,
    '  text: 项目文档',
    `  tagline: ${yamlScalar(tagline)}`,
  ];
  if (links.startLink !== undefined) {
    lines.push(
      '  actions:',
      '    - theme: brand',
      '      text: 开始',
      `      link: ${yamlPlainScalar(links.startLink)}`,
    );
    if (links.quickLink !== undefined) {
      lines.push(
        '    - theme: alt',
        '      text: 快速查阅',
        `      link: ${yamlPlainScalar(links.quickLink)}`,
      );
    }
  }
  lines.push('---', '');
  if (body.length > 0) lines.push(body, '');
  return { content: lines.join('\n'), warnings };
}
