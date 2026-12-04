/**
 * `vitepress_init`：创建 VitePress 标准骨架（卡 4 起工具数 5 → 6）。
 *
 * ## 产物（全部相对 `<root>/<docsRoot>`）
 *
 * - `index.md`：首页，`layout: home` + `hero` / `features`（官方默认主题的
 *   落地页结构，见 `/zh/reference/default-theme-home-page`）；
 * - `guide/index.md`：第一篇指南正文，`layout: doc`；
 * - `.vitepress/config.mts`：站点配置（`defineConfig` 包裹；写 site 元数据、
 *   `appearance`、`lastUpdated`、最小可用的 `themeConfig`；不写 `srcDir`——
 *   VitePress v1 相对 docsRoot 解析，写 docsRoot 会双重解析，见 MUST-FIX 1）；
 * - `package.json`：补 `vitepress` devDependency 与 `docs:dev` / `docs:build`
 *   / `docs:preview` 三个脚本。
 *
 * ## 官方语义对齐（扩展卡 2）
 *
 * 模板以项目实装的 VitePress **1.x 稳定线**为准（官方站 2.0.0-alpha 特性不引入）：
 *
 * - `layout` 是**页面 frontmatter 字段**（`doc` 默认 / `page` / `home`），
 *   不是 site config 顶层项——写进 config 会被静默忽略；
 * - 站点元数据（`title` / `description` / `lang`）从项目 `package.json`
 *   推导，缺项才回退目录名与语言探测；
 * - `locales.root` 是**默认语言**，其文件必须留在 srcDir 根；子 locale 各自
 *   一个子目录，`link` 缺省为 `/<键>/`，`themeConfig` 与顶层浅合并。
 *
 * ## 幂等保护（卡面硬要求）
 *
 * 已有 `.vitepress` 目录或已有 `docs:dev` 脚本时**拒绝覆盖**，返回现状
 * （`created: false` + `conflicts`），让调用方先判断是要改还是新建。理由：
 * 建站是破坏性动作，静默覆盖用户手写配置的代价远高于多问一次。
 *
 * ## 不装依赖
 *
 * 只写 `package.json` 的 devDependencies 声明，**不执行 install**——装依赖
 * 是用户的决定（可能走 pnpm/npm/yarn、可能有私有 registry、可能想锁版本）。
 * 返回体带「需跑 install 后方可 serve」提示，并探测包管理器给出具体命令。
 *
 * ## 默认主题与 i18n
 *
 * - `defaultTheme` 取自该工作区单元（继承 defaults，缺省 `default`）。
 *   非 `default` 时返回体提示需自行安装对应社区主题依赖，**不自动安装**。
 * - `i18n.enabled` 为 true 时写入 `locales` 骨架，语言优先级 = 先分析项目
 *   语言（读 README/package.json 里的中英文线索），后 DSH 宿主语言。
 *   只影响**新项目** init，现有登记项目的文档不受影响。
 *
 * @module dsh-vitepress/tools/init-tool
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  defineTool,
  type ToolDefinition,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';

import {
  findProjectIndex,
  isAbsoluteRoot,
  isEscapingDocsRoot,
  loadWorkspaceUnit,
  normalizeRoot,
  resolveConfigDir,
  updateWorkspaceUnit,
  type VitePressProject,
} from '../store.ts';
import {
  SCAFFOLD_PAGES,
  parseSections,
  renderGuideMd,
  renderIndexMd,
  resolveHomeLinks,
} from '../templates/pages.ts';
import {
  buildNav,
  buildSidebar,
  createNodeScaffoldFs,
  scanDocs,
  type NavItem,
  type SidebarGroup,
} from '../templates/nav.ts';
import { composeHomeFromReadme } from '../templates/readme.ts';
import { json, type JsonLike } from './json.ts';
import {
  ProjectToolError,
  normalizeDocsRoot,
  resolveCallerWorkspace,
  type WorkspaceFace,
} from './project-tools.ts';

/** 工具名（契约测试与文档引用同一份）。 */
export const INIT_TOOL = 'vitepress_init';

/** 松散 JSON 输出 schema。 */
const JSON_OUT = { type: 'json' } as const;

/** init 会写入的配置文件扩展名（固定 mts，与卡 1 探测优先级一致）。 */
export const INIT_CONFIG_FILE = 'config.mts';

/** 写入 `package.json` 的三个文档脚本名。 */
export const INIT_SCRIPT_DEV = 'docs:dev';
export const INIT_SCRIPT_BUILD = 'docs:build';
export const INIT_SCRIPT_PREVIEW = 'docs:preview';

/** init 工具依赖（测试可注入假实现）。 */
export interface InitToolDeps {
  /** 解析插件配置目录（默认按 `$DSH_HOME` 推导）。 */
  configDir?: () => string;
  /** 告警出口（默认 console.warn）。 */
  warn?: (message: string) => void;
  /** 当前时刻（测试可注入）。 */
  now?: () => Date;
  /** 工作区注册表（缺省从 ctx 软取）。 */
  workspaces?: WorkspaceFace;
}

/** init 产物摘要（返回体用）。 */
export interface InitArtifacts {
  /** 实际写入（或已存在且内容一致）的文件，相对项目根。 */
  files: string[];
  /** 因冲突而未写入的文件。 */
  conflicts: string[];
}

/** 站点元数据（从 `package.json` 推导，缺项回退目录名与语言探测）。 */
export interface SiteMetadata {
  /** 站点标题：显式入参 > `package.json` name > 项目目录名。 */
  title: string;
  /** 站点描述：`package.json` description。 */
  description?: string;
  /** `<html lang>` 取值（`zh-CN` / `en-US`）。 */
  lang: string;
  /** `package.json` repository 归一后的 HTTP 地址（用于 `socialLinks`）。 */
  repository?: string;
}

/**
 * `appearance` 三档（官方枚举的语义映射）。
 *
 * - `auto` → `true`：跟随系统深浅色，并提供切换按钮；
 * - `dark` → `'dark'`：默认深色（首次访问强制深色），仍可切换；
 * - `off` → `false`：跟随系统，但**不显示**切换按钮。
 */
export type AppearanceMode = 'auto' | 'dark' | 'off';

/** `appearance` 到配置字面量的映射。 */
const APPEARANCE_LITERAL: Record<AppearanceMode, string> = {
  auto: 'true',
  dark: "'dark'",
  off: 'false',
};

/** 单条 locale（官方 `LocaleSpecificConfig` 的最小子集）。 */
export interface RenderLocale {
  label: string;
  lang: string;
  /** 导航栏翻译菜单用的入口，缺省为 `/<键>/`（官方默认）。 */
  link?: string;
  /** 该语言的导航/侧栏；缺省继承顶层 `themeConfig`。 */
  themeConfig?: {
    nav?: NavItem[];
    sidebar?: SidebarGroup[];
  };
}

/** 生成单引号 JS 字符串字面量（与仓内 prettier `singleQuote` 一致）。 */
function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * 生成首页 markdown。
 *
 * 页面模板已下沉到 `templates/pages.ts`（补充卡 B 的骨架生成复用同一套模板），
 * 这里只做 re-export，保持既有 import 路径与调用点不变。
 */
export { renderGuideMd, renderIndexMd };

/**
 * 生成 VitePress 配置。
 *
 * `srcDir` 入参**只保留类型兼容、永不写入**（V2 评审 MUST-FIX 1）：本插件的
 * dev/serve 一律 `vitepress dev <docsRoot>`，VitePress v1 的 srcDir 相对该
 * root（= docsRoot）解析——写 docsRoot 会双重解析成 `<root>/<docsRoot>/<docsRoot>`，
 * 站点空白。不写 srcDir 时 VitePress 默认 '.'，恰好是正确语义。
 *
 * `themeConfig` 只写官方默认主题的**最小可用集**（nav / sidebar / outline /
 * socialLinks / lastUpdated）：够一个能点的站，又不替用户决定导航结构。
 *
 * @param options 配置选项。
 * @returns `config.mts` 内容。
 */
export function renderConfigMts(options: {
  title: string;
  /** 仅保留兼容；因 MUST-FIX 1 语义修复，本字段被有意忽略。 */
  srcDir?: string;
  defaultTheme: string;
  locales?: Record<string, RenderLocale>;
  /** 站点描述（`package.json` description）。 */
  description?: string;
  /** `<html lang>`（`zh-CN` / `en-US`）。 */
  lang?: string;
  /** 标题模板，如 `':title | 我的项目'`；缺省不加后缀。 */
  titleTemplate?: string;
  /** 深浅色语义，缺省 `auto`（= 官方 `true`）。 */
  appearance?: AppearanceMode;
  /** 是否开 `lastUpdated`（Git 时间戳），缺省开。 */
  lastUpdated?: boolean;
  /** favicon 路径（相对站点 public 目录，需以 `/` 开头）。 */
  favicon?: string;
  /** `package.json` 的 repository，能归一成 GitHub 地址时写入 socialLinks。 */
  repository?: string;
  /** 顶栏导航（按文档目录推断）；缺省写空数组并留注释。 */
  nav?: NavItem[];
  /** 侧栏分组（按文档目录推断）；缺省写空数组并留注释。 */
  sidebar?: SidebarGroup[];
  /** 是否写官方内置本地搜索，缺省开。 */
  search?: boolean;
}): string {
  const lines: string[] = [
    "import { defineConfig } from 'vitepress';",
    '',
    '// 用 defineConfig 包裹：TS 下能拿到完整类型提示（官方推荐写法）。',
    'export default defineConfig({',
    `  title: ${quote(options.title)},`,
  ];
  // srcDir 有意不写入——见函数头注释（VitePress v1 相对 docsRoot 解析）。
  void options.srcDir;
  if (options.description !== undefined && options.description.length > 0) {
    lines.push(`  description: ${quote(options.description)},`);
  }
  if (options.titleTemplate !== undefined) {
    lines.push(`  titleTemplate: ${quote(options.titleTemplate)},`);
  }
  if (options.lang !== undefined) {
    lines.push(`  lang: ${quote(options.lang)},`);
  }
  const appearance = options.appearance ?? 'auto';
  lines.push(
    "  // appearance: true=跟随系统并可切换 / 'dark'=默认深色 / false=不显示切换按钮。",
    `  appearance: ${APPEARANCE_LITERAL[appearance]},`,
  );
  const lastUpdated = options.lastUpdated !== false;
  if (lastUpdated) {
    lines.push(
      '  // lastUpdated: 取每篇文档的 Git 提交时间（非 git 仓库时 VitePress 自动忽略）。',
      '  lastUpdated: true,',
    );
  }
  if (options.favicon !== undefined) {
    lines.push(
      `  head: [['link', { rel: 'icon', href: ${quote(options.favicon)} }]],`,
    );
  }
  const github = toGithubUrl(options.repository);
  lines.push('  themeConfig: {');
  // nav/sidebar 由文档目录扫描推断（补充卡 B）：不再硬编码 `/guide/`，
  // 否则用户删掉 guide/ 后顶栏就指向 404。
  lines.push(...renderNavLines(options.nav ?? [], '    '));
  lines.push(...renderSidebarLines(options.sidebar ?? [], '    '));
  lines.push("    outline: { level: [2, 3], label: '本页目录' },");
  if (options.search !== false) {
    lines.push(
      '    // 官方内置本地搜索：构建时生成索引，不依赖外部检索服务。',
      "    search: { provider: 'local' },",
    );
  }
  lines.push(
    github === undefined
      ? '    // 填 GitHub 仓库地址后会在这里显示图标\n    socialLinks: [],'
      : `    socialLinks: [{ icon: 'github', link: ${quote(github)} }],`,
  );
  if (lastUpdated) {
    lines.push("    lastUpdated: { text: '最后更新于' },");
  }
  lines.push('  },');
  if (options.locales !== undefined) {
    lines.push(
      '  // locales.root 是默认语言（文件留在站点根），其余键对应 <键>/ 子目录。',
      '  // 每个 locale 可覆盖 themeConfig（浅层合并），公共项写在上面的 themeConfig 里。',
      '  locales: {',
    );
    for (const [key, value] of Object.entries(options.locales)) {
      const fields = [
        `label: ${quote(value.label)}`,
        `lang: ${quote(value.lang)}`,
      ];
      if (value.link !== undefined) {
        fields.push(`link: ${quote(value.link)}`);
      }
      const localeTheme = value.themeConfig;
      if (localeTheme === undefined) {
        lines.push(`    ${quote(key)}: { ${fields.join(', ')} },`);
        continue;
      }
      // 显式给该语言单独的 nav/sidebar（多语言各自的目录树）。
      lines.push(`    ${quote(key)}: {`);
      for (const field of fields) lines.push(`      ${field},`);
      lines.push('      themeConfig: {');
      lines.push(...renderNavLines(localeTheme.nav ?? [], '        '));
      lines.push(...renderSidebarLines(localeTheme.sidebar ?? [], '        '));
      lines.push('      },');
      lines.push('    },');
    }
    lines.push('  },');
  }
  if (options.defaultTheme !== 'default') {
    lines.push(`  // 社区主题：${options.defaultTheme}（需自行安装对应依赖）`);
  }
  lines.push('});', '');
  return lines.join('\n');
}

/** 渲染顶栏导航行；空则写空数组 + 一句「为什么空」的注释。 */
function renderNavLines(nav: NavItem[], indent: string): string[] {
  if (nav.length === 0) {
    return [
      `${indent}// 文档目录下还没有可推断的顶层目录：建好目录后重跑 init 会自动补 nav。`,
      `${indent}nav: [],`,
    ];
  }
  const lines = [`${indent}nav: [`];
  for (const item of nav) {
    lines.push(
      `${indent}  { text: ${quote(item.text)}, link: ${quote(item.link)} },`,
    );
  }
  lines.push(`${indent}],`);
  return lines;
}

/** 渲染侧栏分组；空则写空数组 + 注释。 */
function renderSidebarLines(sidebar: SidebarGroup[], indent: string): string[] {
  if (sidebar.length === 0) {
    return [
      `${indent}// 还没有扫描到文档页：加 Markdown 文件后重跑 init 会自动补 sidebar。`,
      `${indent}sidebar: [],`,
    ];
  }
  const lines = [`${indent}sidebar: [`];
  for (const group of sidebar) {
    lines.push(
      `${indent}  {`,
      `${indent}    text: ${quote(group.text)},`,
      `${indent}    items: [`,
    );
    for (const item of group.items) {
      lines.push(
        `${indent}      { text: ${quote(item.text)}, link: ${quote(item.link)} },`,
      );
    }
    lines.push(`${indent}    ],`, `${indent}  },`);
  }
  lines.push(`${indent}],`);
  return lines;
}

/**
 * 把 `package.json` 的 repository 归一成 GitHub HTTP 地址。
 *
 * 支持 `https://…`、`git+https://…`、`git@github.com:a/b.git`、`github:a/b`
 * 与裸 `a/b`；不是 GitHub 仓库时返回 undefined（宁可不显示图标，也不要猜错链接）。
 *
 * @param repository repository 字段原值。
 * @returns 归一后的 URL 或 undefined。
 */
export function toGithubUrl(repository?: string): string | undefined {
  if (repository === undefined) return undefined;
  let value = repository.trim();
  if (value.length === 0) return undefined;
  value = value.replace(/^git\+/, '').replace(/\.git$/, '');
  const ssh = /^git@github\.com:([^/]+)\/(.+)$/.exec(value);
  if (ssh !== null && ssh[1] !== undefined && ssh[2] !== undefined) {
    return `https://github.com/${ssh[1]}/${ssh[2]}`;
  }
  if (/^https?:\/\/github\.com\/[^/]+\/.+$/.test(value)) return value;
  const prefixed = /^github:([\w.-]+)\/([\w.-]+)$/.exec(value);
  if (
    prefixed !== null &&
    prefixed[1] !== undefined &&
    prefixed[2] !== undefined
  ) {
    return `https://github.com/${prefixed[1]}/${prefixed[2]}`;
  }
  const bare = /^([\w.-]+)\/([\w.-]+)$/.exec(value);
  if (bare !== null && bare[1] !== undefined && bare[2] !== undefined) {
    return `https://github.com/${bare[1]}/${bare[2]}`;
  }
  return undefined;
}

/**
 * 从 `package.json` 与项目语言推导站点元数据。
 *
 * @param pkg 已解析的 `package.json`（空对象表示没有该文件）。
 * @param root 项目根绝对路径（回退目录名）。
 * @param lang 语言探测结果。
 * @returns 站点元数据。
 */
export function deriveSiteMetadata(
  pkg: Record<string, unknown>,
  root: string,
  lang: 'zh' | 'en',
): SiteMetadata {
  const name =
    typeof pkg.name === 'string' && pkg.name.trim().length > 0
      ? pkg.name.trim()
      : (root.replace(/\\/g, '/').split('/').pop() ?? 'docs');
  const description =
    typeof pkg.description === 'string' && pkg.description.trim().length > 0
      ? pkg.description.trim()
      : undefined;
  const repository = readRepository(pkg);
  return {
    title: name,
    ...(description === undefined ? {} : { description }),
    lang: lang === 'zh' ? 'zh-CN' : 'en-US',
    ...(repository === undefined ? {} : { repository }),
  };
}

/** 读 `package.json` 的 repository（字符串或 `{ url }` 两种官方形态）。 */
function readRepository(pkg: Record<string, unknown>): string | undefined {
  const value = pkg.repository;
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const url = (value as { url?: unknown }).url;
    if (typeof url === 'string' && url.trim().length > 0) return url.trim();
  }
  return undefined;
}

/**
 * 解析 `appearance` 入参（官方三档语义的短名）。
 *
 * @param value 原始入参（可能 undefined）。
 * @returns 归一后的档位，缺省 `auto`。
 */
export function parseAppearance(value: unknown): AppearanceMode {
  if (value === undefined) return 'auto';
  if (value === 'auto' || value === 'dark' || value === 'off') return value;
  throw new ProjectToolError(
    'invalidInput',
    `appearance 只能是 auto / dark / off（收到 ${JSON.stringify(value)}）。`,
  );
}

/**
 * 探测项目语言，供 i18n 骨架选主语言。
 *
 * 优先级（卡面口径）：先分析项目语言（README 与 package.json 的中英文线索），
 * 后 DSH 宿主语言（`DSH_LANG` / `LANG`）。
 *
 * @param root 项目根绝对路径。
 * @returns 语言代码（`zh` 或 `en`）。
 */
export async function detectProjectLang(root: string): Promise<'zh' | 'en'> {
  const sample = await readFirstAvailable([
    join(root, 'README.md'),
    join(root, 'package.json'),
  ]);
  if (sample !== null) {
    const cjk = (sample.match(/[\u4e00-\u9fa5]/g) ?? []).length;
    const latin = (sample.match(/[A-Za-z]/g) ?? []).length;
    // 中文显著多于拉丁字符才判 zh，避免 "支持中文" 一句就翻转语言。
    if (cjk > 0 && cjk * 4 >= latin) return 'zh';
  }
  const envLang = process.env.DSH_LANG ?? process.env.LANG ?? '';
  return envLang.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

/** 读第一个存在且可读的文件内容（都不存在返回 null）。 */
async function readFirstAvailable(paths: string[]): Promise<string | null> {
  for (const path of paths) {
    try {
      return await readFile(path, 'utf8');
    } catch {
      // 继续尝试下一个。
    }
  }
  return null;
}

/** 探测可用的包管理器（按 lock 文件判断，全部缺失时回落 pnpm）。 */
export async function detectPackageManager(
  root: string,
): Promise<'pnpm' | 'npm' | 'yarn'> {
  const probes: Array<['pnpm' | 'npm' | 'yarn', string]> = [
    ['pnpm', 'pnpm-lock.yaml'],
    ['yarn', 'yarn.lock'],
    ['npm', 'package-lock.json'],
  ];
  for (const [name, file] of probes) {
    try {
      await stat(join(root, file));
      return name;
    } catch {
      // 继续探测。
    }
  }
  return 'pnpm';
}

/** 读并解析 `package.json`（不存在返回空对象，语法错抛明确错误）。 */
async function readPackageJson(root: string): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(join(root, 'package.json'), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new ProjectToolError(
        'invalidProject',
        `${root}/package.json 的顶层不是对象，无法安全写入文档脚本。`,
      );
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof ProjectToolError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new ProjectToolError(
      'invalidProject',
      `${root}/package.json 解析失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** 判断目录是否存在（不区分文件/目录，存在即 true）。 */
async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * 创建 `vitepress_init` 工具。
 *
 * @param ctx cordis 上下文（用于软取 workspaceRegistry）。
 * @param deps 可注入依赖（测试用）。
 * @returns 工具定义。
 */
export function createInitTool(
  ctx: Context,
  deps: InitToolDeps = {},
): ToolDefinition {
  const configDir = deps.configDir ?? ((): string => resolveConfigDir());
  const warn = deps.warn ?? ((message: string): void => console.warn(message));
  const now = deps.now ?? ((): Date => new Date());

  return defineTool({
    name: INIT_TOOL,
    description:
      'Create a standard VitePress skeleton under <root>/<docsRoot>: index.md, .vitepress/config.mts, and package.json devDependency plus docs:dev/docs:build/docs:preview scripts. Refuses to overwrite an existing .vitepress directory or an existing docs:dev script (returns conflicts instead). Does NOT install dependencies — run install yourself afterwards. Reads the workspace defaultTheme and i18n switch; a non-default community theme is only reported, never auto-installed.',
    parameters: {
      root: {
        type: 'string',
        description:
          'Absolute project root. Omit to use the calling session working directory.',
      },
      docsRoot: {
        type: 'string',
        description:
          'Docs directory relative to root (default "docs"). Served as the VitePress root; config.mts intentionally omits srcDir (VitePress resolves srcDir relative to this directory).',
      },
      title: {
        type: 'string',
        description:
          'Site title. Defaults to package.json "name", then the project directory name.',
      },
      appearance: {
        type: 'string',
        description:
          'Dark-mode behavior: "auto" (default, follow system + toggle button), "dark" (default dark), or "off" (follow system, no toggle button).',
      },
      lastUpdated: {
        type: 'boolean',
        description:
          'Enable git-based lastUpdated timestamps (default true; VitePress ignores them outside a git repo).',
      },
      titleTemplate: {
        type: 'string',
        description:
          'Optional page-title template, e.g. ":title | My Project". Omitted means no suffix.',
      },
      favicon: {
        type: 'string',
        description:
          'Optional favicon path served from the site public dir, must start with "/", e.g. "/logo.svg".',
      },
      register: {
        type: 'boolean',
        description:
          'Register the created project in the workspace unit (default true). Pass false to only scaffold files.',
      },
      force: {
        type: 'boolean',
        description:
          'Write even when conflicts exist (default false). Destructive — only after the user explicitly agrees to overwrite.',
      },
      sections: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Doc sections to scaffold, e.g. ["getting-started","guide","reference"]. Omit for the default set (getting-started, guide, reference, api, faq, changelog). Existing directories/pages are never duplicated or overwritten.',
      },
    },
    output: {
      schema: JSON_OUT,
      render: (_args, value): Array<{ type: 'text'; text: string }> => {
        const record = value as {
          created?: boolean;
          root?: string;
          docsRoot?: string;
          title?: string;
          lang?: string;
          appearance?: string;
          lastUpdated?: boolean;
          files?: string[];
          skipped?: string[];
          homeSource?: string;
          homeWarnings?: string[];
          conflicts?: string[];
          registered?: boolean;
          theme?: string;
          themeHint?: string;
          i18n?: boolean;
          installHint?: string;
        };
        const lines: string[] = [];
        if (record.created === true) {
          lines.push(
            `已创建 VitePress 骨架：${record.root}/${record.docsRoot}`,
          );
          for (const file of record.files ?? []) lines.push(`- ${file}`);
          for (const file of record.skipped ?? []) {
            lines.push(`- ${file}（已存在，跳过）`);
          }
          if (record.title !== undefined) {
            lines.push(
              `站点元数据：title=${record.title}、lang=${record.lang ?? 'en-US'}、appearance=${record.appearance ?? 'auto'}、lastUpdated=${record.lastUpdated === true ? '开' : '关'}`,
            );
          }
          if (record.homeSource === 'README.md') {
            lines.push(
              '首页来源：README.md（原文件未改动，正文已收编进 index.md）。',
            );
          }
          for (const warning of record.homeWarnings ?? []) {
            lines.push(`注意：${warning}`);
          }
        } else {
          lines.push('未创建（检测到冲突，未覆盖现有文件）：');
          for (const file of record.conflicts ?? []) lines.push(`- ${file}`);
          lines.push('如确认要覆盖，请带 force=true 重新调用。');
        }
        if (record.registered === true) lines.push('已登记到当前工作区。');
        if (record.i18n === true)
          lines.push('已写入 locales 骨架（i18n 开启）。');
        if (record.themeHint !== undefined) lines.push(record.themeHint);
        if (record.installHint !== undefined) lines.push(record.installHint);
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    isConcurrencySafe: () => false,
    async execute(args, exec: ToolRunContext): Promise<JsonLike> {
      const workspaces =
        deps.workspaces ??
        ((ctx as { get?: (key: string) => unknown }).get?.(
          'workspaceRegistry',
        ) as WorkspaceFace | undefined);
      const workspace = await resolveCallerWorkspace(workspaces, exec);

      const argsRecord = args as {
        root?: unknown;
        docsRoot?: unknown;
        title?: unknown;
        sections?: unknown;
        appearance?: unknown;
        lastUpdated?: unknown;
        titleTemplate?: unknown;
        favicon?: unknown;
        register?: unknown;
        force?: unknown;
      };

      const rootRaw = argsRecord.root;
      if (rootRaw !== undefined && typeof rootRaw !== 'string') {
        throw new ProjectToolError('invalidInput', 'root 必须是字符串。');
      }
      const root =
        typeof rootRaw === 'string' && rootRaw.trim().length > 0
          ? normalizeRoot(rootRaw.trim())
          : normalizeRoot(workspace.path);

      if (!isAbsoluteRoot(root)) {
        throw new ProjectToolError(
          'invalidInput',
          `root 必须是绝对路径（收到 ${JSON.stringify(root)}）。`,
        );
      }

      const docsRootRaw = argsRecord.docsRoot;
      if (docsRootRaw !== undefined && typeof docsRootRaw !== 'string') {
        throw new ProjectToolError('invalidInput', 'docsRoot 必须是字符串。');
      }
      const docsRoot = normalizeDocsRoot(
        typeof docsRootRaw === 'string' ? docsRootRaw : 'docs',
      );
      if (isEscapingDocsRoot(docsRoot)) {
        throw new ProjectToolError(
          'invalidInput',
          `docsRoot 不能逃出项目根（收到 ${JSON.stringify(docsRoot)}）。`,
        );
      }

      const titleRaw = argsRecord.title;
      if (titleRaw !== undefined && typeof titleRaw !== 'string') {
        throw new ProjectToolError('invalidInput', 'title 必须是字符串。');
      }
      const explicitTitle =
        typeof titleRaw === 'string' && titleRaw.trim().length > 0
          ? titleRaw.trim()
          : undefined;

      const appearanceRaw = argsRecord.appearance;
      if (appearanceRaw !== undefined && typeof appearanceRaw !== 'string') {
        throw new ProjectToolError('invalidInput', 'appearance 必须是字符串。');
      }
      const appearance = parseAppearance(appearanceRaw);

      const lastUpdatedRaw = argsRecord.lastUpdated;
      if (lastUpdatedRaw !== undefined && typeof lastUpdatedRaw !== 'boolean') {
        throw new ProjectToolError(
          'invalidInput',
          'lastUpdated 必须是布尔值。',
        );
      }
      const lastUpdated = lastUpdatedRaw !== false;

      const titleTemplateRaw = argsRecord.titleTemplate;
      if (
        titleTemplateRaw !== undefined &&
        typeof titleTemplateRaw !== 'string'
      ) {
        throw new ProjectToolError(
          'invalidInput',
          'titleTemplate 必须是字符串。',
        );
      }
      const titleTemplate =
        typeof titleTemplateRaw === 'string' &&
        titleTemplateRaw.trim().length > 0
          ? titleTemplateRaw.trim()
          : undefined;

      const faviconRaw = argsRecord.favicon;
      if (faviconRaw !== undefined && typeof faviconRaw !== 'string') {
        throw new ProjectToolError('invalidInput', 'favicon 必须是字符串。');
      }
      const favicon =
        typeof faviconRaw === 'string' && faviconRaw.trim().length > 0
          ? faviconRaw.trim()
          : undefined;
      if (favicon !== undefined && !favicon.startsWith('/')) {
        throw new ProjectToolError(
          'invalidInput',
          `favicon 必须以 / 开头（相对站点 public 目录，收到 ${JSON.stringify(favicon)}）。`,
        );
      }

      const force = argsRecord.force === true;
      const register = argsRecord.register !== false;
      const sectionsParsed = parseSections(argsRecord.sections);
      if (sectionsParsed.invalid.length > 0) {
        throw new ProjectToolError(
          'invalidInput',
          `sections 含未知分节：${sectionsParsed.invalid.join('、')}；可用值：getting-started、guide、reference、api、changelog、faq。`,
        );
      }
      const sections = sectionsParsed.sections;

      const configDirValue = configDir();
      const unit = await loadWorkspaceUnit(configDirValue, workspace.id, warn);

      // 冲突检测：已有 .vitepress 或已有 docs:dev 脚本即视为「已建站」。
      const vitepressDir = join(root, docsRoot, '.vitepress');
      const configPath = join(vitepressDir, INIT_CONFIG_FILE);
      const conflicts: string[] = [];
      if (await pathExists(vitepressDir)) {
        conflicts.push(`${docsRoot}/.vitepress/（目录已存在）`);
      }
      const pkg = await readPackageJson(root);
      // 站点元数据从 package.json 推导（官方 site-config 的 title/description/lang），
      // 显式 title 入参仍然优先——用户明确给的名字不该被包名顶掉。
      const siteLang = await detectProjectLang(root);
      const metadata = deriveSiteMetadata(pkg, root, siteLang);
      const title = explicitTitle ?? metadata.title;
      const scripts =
        typeof pkg.scripts === 'object' && pkg.scripts !== null
          ? (pkg.scripts as Record<string, unknown>)
          : {};
      if (typeof scripts[INIT_SCRIPT_DEV] === 'string') {
        conflicts.push(`package.json 已有 ${INIT_SCRIPT_DEV} 脚本`);
      }

      const theme = unit.defaultTheme;
      const themeHint =
        theme === 'default'
          ? undefined
          : `已按工作区默认主题「${theme}」写入提示；社区主题需自行安装对应依赖（本工具不自动安装）。`;

      if (conflicts.length > 0 && !force) {
        return json({
          created: false,
          root,
          docsRoot,
          title,
          lang: metadata.lang,
          files: [],
          conflicts,
          registered: false,
          theme,
          ...(themeHint === undefined ? {} : { themeHint }),
          i18n: unit.i18n.enabled,
        });
      }

      const files: string[] = [];
      await mkdir(vitepressDir, { recursive: true });

      // index.md：README 收编优先（README 是项目门面，正文不该丢），否则用模板。
      const skipped: string[] = [];
      const homeWarnings: string[] = [];
      const locales = unit.i18n.enabled ? await buildLocales(root) : undefined;
      const localeKeys =
        locales === undefined
          ? []
          : Object.keys(locales).filter((key) => key !== 'root');
      const homeLinks = resolveHomeLinks(sections);
      const startLink = homeLinks.startLink;
      const quickLink = homeLinks.quickLink;
      const indexPath = join(root, docsRoot, 'index.md');
      let homeSource: 'generated' | 'README.md' = 'generated';
      if (await pathExists(indexPath)) {
        skipped.push(`${docsRoot}/index.md`);
      } else {
        const readme = await readReadme(root);
        if (readme === null) {
          await writeFile(
            indexPath,
            renderIndexMd(title, metadata.description, startLink, quickLink),
            'utf8',
          );
        } else {
          const home = composeHomeFromReadme(
            readme,
            title,
            metadata.description,
            sections,
          );
          await writeFile(indexPath, home.content, 'utf8');
          homeSource = 'README.md';
          homeWarnings.push(...home.warnings);
        }
        files.push(`${docsRoot}/index.md`);
      }

      /**
       * 写一个骨架页：已存在就记 skipped 并跳过——幂等比「补全」重要，
       * 用户手写的页面绝不能被重复 init 覆盖。
       */
      const writeSection = async (
        page: (typeof SCAFFOLD_PAGES)[number],
        prefix: string,
      ): Promise<void> => {
        const rel = prefix === '' ? page.path : `${prefix}/${page.path}`;
        const abs = join(root, docsRoot, rel);
        if (await pathExists(abs)) {
          skipped.push(`${docsRoot}/${rel}`);
          return;
        }
        // 子 locale 的目录本身可能还不存在，统一 recursive 兜住。
        await mkdir(join(root, docsRoot, prefix, page.dir), {
          recursive: true,
        });
        await writeFile(abs, page.render(title), 'utf8');
        files.push(`${docsRoot}/${rel}`);
      };

      // 多页骨架：按选中的分节逐个落文件（首页已在上面处理）。
      for (const page of SCAFFOLD_PAGES) {
        if (page.path === 'index.md') continue;
        if (!sections.includes(page.section)) continue;
        await writeSection(page, '');
      }

      // 子 locale：每个语言一份同样的骨架（内容待翻译）。只在配置里声明
      // `/<键>/` 却不落文件的话，切语言就是 404（V2 评审 MUST-FIX）。
      for (const key of localeKeys) {
        // 每个语言的入口首页也要落文件（SCAFFOLD_PAGES 不含 index.md）。
        const localeIndex = join(root, docsRoot, key, 'index.md');
        if (await pathExists(localeIndex)) {
          skipped.push(`${docsRoot}/${key}/index.md`);
        } else {
          await mkdir(join(root, docsRoot, key), { recursive: true });
          // 子 locale 的按钮要指向**本语言**的页面，否则点「开始」会跳回主语言。
          await writeFile(
            localeIndex,
            renderIndexMd(
              title,
              metadata.description,
              startLink === undefined ? undefined : localeLink(startLink, key),
              quickLink === undefined ? undefined : localeLink(quickLink, key),
            ),
            'utf8',
          );
          files.push(`${docsRoot}/${key}/index.md`);
        }
        for (const page of SCAFFOLD_PAGES) {
          if (!sections.includes(page.section)) continue;
          await writeSection(page, key);
        }
      }

      // sidebar/nav 从**写盘后**的目录树推断：刚建出来的页也要进侧栏。
      const scaffoldFs = createNodeScaffoldFs();
      const scanned = await scanDocs(scaffoldFs, join(root, docsRoot));
      // 子 locale 是独立站点分支，不能混进根语言的侧栏。
      const rootPages = scanned.filter(
        (page) =>
          !localeKeys.some(
            (key) => page.rel === key || page.rel.startsWith(`${key}/`),
          ),
      );
      const nav = buildNav(rootPages);
      const sidebar = buildSidebar(rootPages);
      const localeThemeConfig: Record<
        string,
        { nav: NavItem[]; sidebar: SidebarGroup[] }
      > = {};
      for (const key of localeKeys) {
        const pages = await scanDocs(scaffoldFs, join(root, docsRoot, key));
        // 子 locale 的站点根是 `/<键>/`，链接要带前缀，否则点侧栏跳回根语言。
        localeThemeConfig[key] = {
          nav: buildNav(pages).map((item) => ({
            ...item,
            link: localeLink(item.link, key),
          })),
          sidebar: buildSidebar(pages).map((group) => ({
            ...group,
            items: group.items.map((item) => ({
              ...item,
              link: localeLink(item.link, key),
            })),
          })),
        };
      }
      const localesWithTheme: Record<string, RenderLocale> | undefined =
        locales === undefined
          ? undefined
          : Object.fromEntries(
              Object.entries(locales).map(
                ([key, value]): [string, RenderLocale] => {
                  const theme = localeThemeConfig[key];
                  return [
                    key,
                    theme === undefined
                      ? value
                      : { ...value, themeConfig: theme },
                  ];
                },
              ),
            );

      // config.mts：force 时才覆盖。
      if (!(await pathExists(configPath)) || force) {
        await writeFile(
          configPath,
          renderConfigMts({
            title,
            // V2 评审（MUST-FIX 1）：不写 srcDir。VitePress v1 的 srcDir
            // 相对 root（= docsRoot）解析，把 docsRoot 写进去会双重解析成
            // `<root>/<docsRoot>/<docsRoot>`，站点直接空。保持默认 '.'。
            defaultTheme: theme,
            ...(metadata.description === undefined
              ? {}
              : { description: metadata.description }),
            lang: metadata.lang,
            ...(metadata.repository === undefined
              ? {}
              : { repository: metadata.repository }),
            ...(titleTemplate === undefined ? {} : { titleTemplate }),
            ...(favicon === undefined ? {} : { favicon }),
            appearance,
            lastUpdated,
            nav,
            sidebar,
            ...(localesWithTheme === undefined
              ? {}
              : { locales: localesWithTheme }),
          }),
          'utf8',
        );
        files.push(`${docsRoot}/.vitepress/${INIT_CONFIG_FILE}`);
      }

      // package.json：补 devDependency 与三个脚本。
      const nextPkg: Record<string, unknown> = { ...pkg };
      const devDeps =
        typeof pkg.devDependencies === 'object' && pkg.devDependencies !== null
          ? (pkg.devDependencies as Record<string, unknown>)
          : {};
      if (devDeps.vitepress === undefined) {
        nextPkg.devDependencies = { ...devDeps, vitepress: '^1.6.4' };
      }
      const nextScripts: Record<string, unknown> = { ...scripts };
      const prefix = docsRoot === '.' ? '' : `${docsRoot}/`;
      nextScripts[INIT_SCRIPT_DEV] = `vitepress dev ${prefix || '.'}`;
      nextScripts[INIT_SCRIPT_BUILD] = `vitepress build ${prefix || '.'}`;
      nextScripts[INIT_SCRIPT_PREVIEW] = `vitepress preview ${prefix || '.'}`;
      nextPkg.scripts = nextScripts;
      await writeFile(
        join(root, 'package.json'),
        `${JSON.stringify(nextPkg, null, 2)}\n`,
        'utf8',
      );
      files.push('package.json');

      let registered = false;
      if (register) {
        const project: VitePressProject = {
          root,
          docsRoot,
          mode: 'dev',
        };
        await updateWorkspaceUnit(
          configDirValue,
          workspace.id,
          (document) => {
            const projects = document.projects ?? [];
            const index = findProjectIndex(projects, root);
            if (index >= 0) {
              projects[index] = {
                ...project,
                ...pickPreserved(projects[index]),
              };
            } else {
              projects.push(project);
            }
            document.projects = projects;
          },
          now(),
          warn,
        );
        registered = true;
      }

      const pm = await detectPackageManager(root);
      const installCmd =
        pm === 'pnpm' ? 'pnpm install' : pm === 'yarn' ? 'yarn' : 'npm install';

      return json({
        created: true,
        root,
        docsRoot,
        title,
        lang: metadata.lang,
        appearance,
        lastUpdated,
        files,
        skipped,
        conflicts,
        registered,
        homeSource,
        homeWarnings,
        theme,
        ...(themeHint === undefined ? {} : { themeHint }),
        i18n: unit.i18n.enabled,
        installHint: `已写入 vitepress 依赖声明但未安装；先跑 \`${installCmd}\`，再用 vitepress_serve 启动。`,
      });
    },
  });
}

/** 给子 locale 的站内链接加上 `/<键>` 前缀（`/` 本身变成 `/<键>/`）。 */
function localeLink(link: string, key: string): string {
  return link === '/' ? `/${key}/` : `/${key}${link}`;
}

/** 读项目根 README（常见大小写变体）；都没有则返回 null。 */
async function readReadme(root: string): Promise<string | null> {
  for (const name of [
    'README.md',
    'readme.md',
    'Readme.md',
    'README.markdown',
  ]) {
    try {
      return await readFile(join(root, name), 'utf8');
    } catch {
      // 换下一个变体继续找
    }
  }
  return null;
}

/** 保留既有项目上的用户自定义字段（重复 init 不该清掉 mode/docsRoot/port/customContext）。 */
function pickPreserved(
  existing: VitePressProject | undefined,
): Partial<VitePressProject> {
  if (existing === undefined) return {};
  return {
    // V2 评审（MUST-FIX 7）：mode/docsRoot 也是用户既有登记——面板改成
    // preview 的项目不能被重复 init 静默改回 dev；docsRoot 同理。
    ...(existing.mode === undefined ? {} : { mode: existing.mode }),
    ...(existing.docsRoot === undefined ? {} : { docsRoot: existing.docsRoot }),
    ...(existing.port === undefined ? {} : { port: existing.port }),
    ...(existing.customContext === undefined
      ? {}
      : { customContext: existing.customContext }),
  };
}

/**
 * 构造 i18n locales 骨架。
 *
 * 语言优先级：先分析项目语言，后 DSH 宿主语言。主语言落根（`root`），
 * 另一语言作为附加 locale——这样默认访问就是项目主语言。
 *
 * 子 locale 显式写 `link: '/<键>/'`（官方缺省值，写出来是为了让「这个语言
 * 的入口在哪」在配置里可读）；主语言不写 `link`——它就在站点根。
 *
 * @param root 项目根绝对路径。
 * @returns `locales` 配置。
 */
export async function buildLocales(
  root: string,
): Promise<Record<string, RenderLocale>> {
  const lang = await detectProjectLang(root);
  if (lang === 'zh') {
    return {
      root: { label: '简体中文', lang: 'zh-CN' },
      en: { label: 'English', lang: 'en-US', link: '/en/' },
    };
  }
  return {
    root: { label: 'English', lang: 'en-US' },
    zh: { label: '简体中文', lang: 'zh-CN', link: '/zh/' },
  };
}

/** 供测试断言：init 写入的配置绝对路径。 */
export function initConfigPath(root: string, docsRoot: string): string {
  return join(root, docsRoot, '.vitepress', INIT_CONFIG_FILE);
}
