/**
 * `vitepress_init`：创建 VitePress 标准骨架（卡 4 起工具数 5 → 6）。
 *
 * ## 产物（全部相对 `<root>/<docsRoot>`）
 *
 * - `index.md`：首页（带 VitePress home layout frontmatter）；
 * - `.vitepress/config.mts`：站点配置（不写 `srcDir`——VitePress v1 相对
 *   docsRoot 解析，写 docsRoot 会双重解析，见 MUST-FIX 1 说明）；
 * - `package.json`：补 `vitepress` devDependency 与 `docs:dev` / `docs:build`
 *   / `docs:preview` 三个脚本。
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

/**
 * 生成首页 markdown。
 *
 * 用 VitePress 的 `home` layout：开箱即用，用户不用先懂 frontmatter 就能看到
 * 一个能跑的站点。hero 文案保持中性，避免替用户决定项目定位。
 *
 * @param title 站点标题。
 * @returns 首页内容。
 */
export function renderIndexMd(title: string): string {
  return `---
layout: home

hero:
  name: ${title}
  text: 项目文档
  tagline: 由 dsh-vitepress 生成，按需修改
  actions:
    - theme: brand
      text: 开始
      link: /guide/
---

## 快速开始

在 \`docs/guide/index.md\` 写第一篇文档，然后运行 \`pnpm docs:dev\` 预览。
`;
}

/**
 * 生成 VitePress 配置。
 *
 * `srcDir` 入参**只保留类型兼容、永不写入**（V2 评审 MUST-FIX 1）：本插件的
 * dev/serve 一律 `vitepress dev <docsRoot>`，VitePress v1 的 srcDir 相对该
 * root（= docsRoot）解析——写 docsRoot 会双重解析成 `<root>/<docsRoot>/<docsRoot>`，
 * 站点空白。不写 srcDir 时 VitePress 默认 '.'，恰好是正确语义。
 *
 * @param options 配置选项。
 * @returns `config.mts` 内容。
 */
export function renderConfigMts(options: {
  title: string;
  /** 仅保留兼容；因 MUST-FIX 1 语义修复，本字段被有意忽略。 */
  srcDir?: string;
  defaultTheme: string;
  locales?: Record<string, { label: string; lang: string }>;
}): string {
  const lines: string[] = [
    "import { defineConfig } from 'vitepress';",
    '',
    'export default defineConfig({',
    `  title: ${JSON.stringify(options.title)},`,
  ];
  // srcDir 有意不写入——见函数头注释（VitePress v1 相对 docsRoot 解析）。
  void options.srcDir;
  if (options.locales !== undefined) {
    lines.push('  locales: {');
    for (const [key, value] of Object.entries(options.locales)) {
      lines.push(
        `    ${JSON.stringify(key)}: { label: ${JSON.stringify(value.label)}, lang: ${JSON.stringify(value.lang)} },`,
      );
    }
    lines.push('  },');
  }
  if (options.defaultTheme !== 'default') {
    lines.push(`  // 社区主题：${options.defaultTheme}（需自行安装对应依赖）`);
  }
  lines.push('});', '');
  return lines.join('\n');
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
        description: 'Site title. Defaults to the project directory name.',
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
    },
    output: {
      schema: JSON_OUT,
      render: (_args, value): Array<{ type: 'text'; text: string }> => {
        const record = value as {
          created?: boolean;
          root?: string;
          docsRoot?: string;
          files?: string[];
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
      const title =
        typeof titleRaw === 'string' && titleRaw.trim().length > 0
          ? titleRaw.trim()
          : (root.replace(/\\/g, '/').split('/').pop() ?? 'docs');

      const force = argsRecord.force === true;
      const register = argsRecord.register !== false;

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

      // index.md：已存在则保留（用户可能已经写了内容）。
      const indexPath = join(root, docsRoot, 'index.md');
      if (!(await pathExists(indexPath))) {
        await writeFile(indexPath, renderIndexMd(title), 'utf8');
        files.push(`${docsRoot}/index.md`);
      }

      // config.mts：force 时才覆盖。
      if (!(await pathExists(configPath)) || force) {
        const locales = unit.i18n.enabled
          ? await buildLocales(root)
          : undefined;
        await writeFile(
          configPath,
          renderConfigMts({
            title,
            // V2 评审（MUST-FIX 1）：不写 srcDir。VitePress v1 的 srcDir
            // 相对 root（= docsRoot）解析，把 docsRoot 写进去会双重解析成
            // `<root>/<docsRoot>/<docsRoot>`，站点直接空。保持默认 '.'。
            defaultTheme: theme,
            ...(locales === undefined ? {} : { locales }),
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
        files,
        conflicts,
        registered,
        theme,
        ...(themeHint === undefined ? {} : { themeHint }),
        i18n: unit.i18n.enabled,
        installHint: `已写入 vitepress 依赖声明但未安装；先跑 \`${installCmd}\`，再用 vitepress_serve 启动。`,
      });
    },
  });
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
 * @param root 项目根绝对路径。
 * @returns `locales` 配置。
 */
async function buildLocales(
  root: string,
): Promise<Record<string, { label: string; lang: string }>> {
  const lang = await detectProjectLang(root);
  if (lang === 'zh') {
    return {
      root: { label: '简体中文', lang: 'zh-CN' },
      en: { label: 'English', lang: 'en-US' },
    };
  }
  return {
    root: { label: 'English', lang: 'en-US' },
    zh: { label: '简体中文', lang: 'zh-CN' },
  };
}

/** 供测试断言：init 写入的配置绝对路径。 */
export function initConfigPath(root: string, docsRoot: string): string {
  return join(root, docsRoot, '.vitepress', INIT_CONFIG_FILE);
}
