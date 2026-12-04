/**
 * `config.mts` / 主题入口文本补丁（卡 4 命令面）。
 *
 * 两条命令都要改 VitePress 配置，但**不能整份重写**——用户的配置里可能有
 * 侧栏、搜索、社交链接等手写内容，整份覆盖等于删配置。这里只做两件事：
 *
 * - `locales:`：**已有就不动**（不猜用户手写的多语言结构），只在没有时插入；
 * - 主题：**写 `.vitepress/theme/index.ts` 入口文件**，不碰 config。
 *
 * ⚠️ 为什么主题不走 `config.mts` 的 `theme:` 字段（V2 评审 MUST-FIX 2）：
 * VitePress v1 的 `UserConfig` **没有 `theme` 键**——写了会被静默忽略。社区
 * 主题的正确接法是 `.vitepress/theme/index.{js,ts}` 入口（默认导出主题对象）
 * 或 `extends`。所以主题命令改写成入口文件，并在返回文本里说明这一点。
 *
 * 写入走 `writeFileAtomic`（随机后缀兄弟文件 + rename），避免写到一半留下
 * 半截配置。
 *
 * @module dsh-vitepress/commands/config-patch
 */
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';

/** 补丁结果。 */
export interface ConfigPatchResult {
  /** 补丁后的文本（未改动时与入参一致）。 */
  source: string;
  /** 是否真的改了。 */
  changed: boolean;
  /** 没改时的说明（给用户看的理由）。 */
  note?: string;
}

/** VitePress 默认导出对象的定位（兼容 `defineConfig({` 与裸 `{`）。 */
const EXPORT_DEFAULT_RE = /export default\s+(?:defineConfig\(\s*)?\{/;

/** 已有 `locales:` 字段的定位。 */
const LOCALES_RE = /(^|\n)[ \t]*locales\s*:/;

/**
 * 计算项目配置文件路径。
 *
 * @param root 项目根绝对路径。
 * @param docsRoot 文档目录（相对项目根）。
 * @returns `config.mts` 绝对路径。
 */
export function configPathFor(root: string, docsRoot: string): string {
  return join(root, docsRoot, '.vitepress', 'config.mts');
}

/**
 * 读配置文件（不存在返回 null）。
 *
 * @param configPath 配置路径。
 * @returns 文件文本或 null。
 */
export async function readConfigText(
  configPath: string,
): Promise<string | null> {
  try {
    return await readFile(configPath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * 原子写配置文件。
 *
 * @param configPath 配置路径。
 * @param text 文件内容。
 */
export async function writeConfigText(
  configPath: string,
  text: string,
): Promise<void> {
  await mkdir(dirname(configPath), { recursive: true });
  // mode 必须显式给出（dsh-atomic-write 的契约：权限位在每个调用点可见）。
  await writeFileAtomic(configPath, text, { mode: 0o644 });
}

/**
 * 生成最小可用配置（项目还没有 `config.mts` 时用）。
 *
 * @param title 站点标题。
 * @returns 配置文本。
 */
export function renderBaseConfig(title: string): string {
  return [
    "import { defineConfig } from 'vitepress';",
    '',
    'export default defineConfig({',
    `  title: ${quote(title)},`,
    '});',
    '',
  ].join('\n');
}

/**
 * 生成单引号 JS 字符串字面量。
 *
 * 本仓 prettier 用 `singleQuote: true`，用户站点的 `config.mts` 也按同样风格
 * 书写更自然；这里显式转义而不是直接套 `JSON.stringify`（后者出双引号）。
 *
 * @param value 原始值。
 * @returns 单引号字面量。
 */
function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * 计算主题入口文件路径（VitePress 官方约定的社区主题接法）。
 *
 * @param root 项目根绝对路径。
 * @param docsRoot 文档目录（相对项目根）。
 * @returns `.vitepress/theme/index.ts` 绝对路径。
 */
export function themeEntryPath(root: string, docsRoot: string): string {
  return join(root, docsRoot, '.vitepress', 'theme', 'index.ts');
}

/**
 * 生成主题入口文件内容。
 *
 * `default` 表示内置默认主题——此时入口文件只需重新导出 VitePress 的默认
 * 主题（保持入口存在、便于后续自定义 CSS 扩展）。
 *
 * @param theme 主题包名（`default` = 内置默认主题）。
 * @returns 入口文件文本。
 */
export function renderThemeEntry(theme: string): string {
  const target =
    theme === 'default' ? 'vitepress/dist/client/theme-default' : theme;
  return [
    '// 由 dsh-vitepress 的 /vitepress-theme 命令生成。',
    '// VitePress 通过这个入口加载主题——改主题请改这里，不是 config.mts。',
    `import Theme from '${target}';`,
    '',
    'export default Theme;',
    '',
  ].join('\n');
}

/**
 * 写入 `locales` 字段。
 *
 * 已有 `locales` 时**不覆盖**：用户手写的多语言结构可能带 label 之外的定制，
 * 命令不该替他决定。
 *
 * @param source 原配置文本。
 * @param locales 语言表（key → label/lang/link）。
 * @returns 补丁结果。
 */
export function patchLocales(
  source: string,
  locales: Record<string, { label: string; lang: string; link?: string }>,
): ConfigPatchResult {
  if (LOCALES_RE.test(source)) {
    return {
      source,
      changed: false,
      note: '配置里已有 `locales` 块，未改动（避免覆盖你手写的多语言结构）。',
    };
  }
  const anchor = EXPORT_DEFAULT_RE.exec(source);
  if (anchor === null) {
    return {
      source,
      changed: false,
      note: '配置里找不到 `export default {`，未写入 locales（请手工调整 config.mts）。',
    };
  }
  const lines = ['  locales: {'];
  for (const [key, value] of Object.entries(locales)) {
    const fields = [
      `label: ${quote(value.label)}`,
      `lang: ${quote(value.lang)}`,
    ];
    // 子 locale 显式写 link（官方缺省 `/<键>/`）：导航栏翻译菜单按它跳转。
    if (value.link !== undefined) {
      fields.push(`link: ${quote(value.link)}`);
    }
    lines.push(`    ${quote(key)}: { ${fields.join(', ')} },`);
  }
  lines.push('  },');
  const insertAt = anchor.index + anchor[0].length;
  const patched = `${source.slice(0, insertAt)}\n${lines.join('\n')}${source.slice(insertAt)}`;
  return { source: patched, changed: true };
}
