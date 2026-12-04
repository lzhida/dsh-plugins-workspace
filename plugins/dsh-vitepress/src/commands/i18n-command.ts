/**
 * 「现有文档切换多语言」命令（卡 4 命令面第二条）。
 *
 * 语义（对齐 VitePress 官方 i18n 约定，见 vitepress.dev/guide/i18n）：
 * `locales.root` 是**默认语言**，其文件必须留在 srcDir **根**；其他语言各自
 * 一个子目录（`docs/<次语言>/`）。因此本命令：
 *
 * - **主语言文件原地不动**（留在 `docs/` 根，对应 `locales.root`）；
 * - 只搬/建次语言目录（已有内容 → 移入 `docs/<次语言>/`；无内容 → 建目录 +
 *   `index.md` 占位）；
 * - `config.mts` 写 `locales: { root: {lang: 主语言}, <次语言>: {...} }`。
 *
 * 这是**破坏性结构变更**（文件被移动、相对链接可能失效），所以：
 *
 * - 必须先向用户确认，拒绝或没有交互面 ⇒ **中止，一个字节都不动**；
 * - 已有 `locales` 块的配置**不覆盖**（不猜用户手写的多语言结构）；
 * - 主语言优先级：命令行显式指定 > 项目语言（README / package.json 的中英
 *   文线索，`detectProjectLang`）> 宿主语言，与 `vitepress_init` 一致。
 *
 * 本命令只做**结构**改造（搬文件 + 写配置）。逐篇内容的翻译仍由 agent 后续
 * 完成——命令结果直接进 UI、不经过模型（宿主
 * `docs/subsystems/commands.zh.md`），所以这里不假装能把活派给模型。
 *
 * @module dsh-vitepress/commands/i18n-command
 */
import { mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';

import { resolveConfigDir, updateWorkspaceUnit } from '../store.ts';
import { detectProjectLang } from '../tools/init-tool.ts';
import { askUser } from './ask.ts';
import {
  configPathFor,
  patchLocales,
  readConfigText,
  renderBaseConfig,
  writeConfigText,
} from './config-patch.ts';
import {
  CommandError,
  pickProject,
  readCommandArgument,
  resolveCommandScope,
  type CommandInvocationFace,
  type CommandOutcome,
  type CommandScopeDeps,
} from './scope.ts';

/** i18n 命令依赖。 */
export interface I18nCommandDeps extends CommandScopeDeps {
  /** 当前时刻（测试可注入）。 */
  now?: () => Date;
}

/** 语言代码校验（`zh` / `en` / `zh-CN` 这类）。 */
const LANG_RE = /^[a-z]{2}(-[A-Za-z]{2,})?$/i;

/** 语言展示名。 */
function langLabel(lang: string): string {
  const base = lang.split('-')[0]?.toLowerCase() ?? lang;
  if (base === 'zh') return '中文';
  if (base === 'en') return 'English';
  return lang;
}

/**
 * 运行多语言切换命令。
 *
 * @param ctx cordis 上下文。
 * @param invocation 命令调用上下文。
 * @param deps 依赖。
 * @returns 命令结果。
 */
export async function runI18nCommand(
  ctx: Context,
  invocation: CommandInvocationFace,
  deps: I18nCommandDeps = {},
): Promise<CommandOutcome> {
  const warn = deps.warn ?? (() => {});
  const configDir = deps.configDir ?? resolveConfigDir;
  const scope = await resolveCommandScope(ctx, invocation, deps);
  if (scope.projects.length === 0) {
    throw new CommandError(
      'noRegisteredProject',
      '当前工作区没有登记的 VitePress 项目。先用 vitepress_init 建站，或在侧栏面板登记已有项目。',
    );
  }
  const project = await pickProject(ctx, invocation, scope.projects);
  if (project === undefined) {
    return { kind: 'success', text: '已取消，未做任何改动。' };
  }

  const languages = await resolveLanguages(project.root, invocation);
  const [primary, secondary] = languages;
  if (primary === undefined || secondary === undefined) {
    return {
      kind: 'error',
      text: '语言参数无效，已中止、未做任何改动。请显式带上语言：/vitepress-i18n zh,en。',
    };
  }

  const answer = await askUser(
    ctx,
    'vitepress-i18n',
    `切换为多语言结构会把 ${project.docsRoot}/<次语言> 以外的语言文档移入对应子目录（主语言留在根目录），并在 config.mts 写入 locales。确认继续？`,
    [{ label: '确认切换' }, { label: '取消' }],
    invocation.signal,
  );
  // 先判「拿不到交互面」，再读 answered 分支的 selected——不可用分支没有该字段。
  if (answer.kind === 'unavailable') {
    return {
      kind: 'error',
      text: `无法询问确认（${answer.reason}）已中止、未做任何改动。`,
    };
  }
  if (answer.kind === 'declined' || answer.selected[0] === '取消') {
    return { kind: 'success', text: '已取消，未做任何改动。' };
  }

  // V2 评审（MUST-FIX 3）：VitePress 的 locales.root 就是默认语言，其文件
  // 必须留在 srcDir 根——主语言文件**原地不动**，只有次语言需要目录。
  const docsDir = join(project.root, project.docsRoot);
  const secondaryDir = join(docsDir, secondary);
  await mkdir(secondaryDir, { recursive: true });

  // 次语言若已有自己的内容目录（比如用户之前手建过 docs/en/），不再搬动；
  // 否则把散落在根的**次语言文件**搬进去（文件名带语言后缀的简单启发：
  // `<name>.<lang>.md` / `<name>-<lang>.md`）。
  const moved: string[] = [];
  const skipped: string[] = [];
  const entries = await readdir(docsDir, { withFileTypes: true });
  const secondarySuffixes = [
    `.${secondary.toLowerCase()}.md`,
    `-${secondary.toLowerCase()}.md`,
  ];
  for (const entry of entries) {
    if (entry.isDirectory()) continue;
    const lower = entry.name.toLowerCase();
    if (!lower.endsWith('.md')) continue;
    if (secondarySuffixes.some((suffix) => lower.endsWith(suffix))) {
      const from = join(docsDir, entry.name);
      const to = join(secondaryDir, entry.name);
      try {
        await stat(to);
        skipped.push(entry.name);
        continue;
      } catch {
        // 目标不存在，正常搬迁。
      }
      await rename(from, to);
      moved.push(entry.name);
    }
  }

  const secondaryIndex = join(secondaryDir, 'index.md');
  if (!(await exists(secondaryIndex))) {
    await writeFile(
      secondaryIndex,
      `# ${langLabel(secondary)}\n\n该语言的文档待补齐（由 agent 按主语言内容逐篇翻译）。\n`,
      'utf8',
    );
  }

  const configPath = configPathFor(project.root, project.docsRoot);
  const original = await readConfigText(configPath);
  const base = original ?? renderBaseConfig(basename(project.root));
  // VitePress 语义：root = 默认语言（主语言，文件在 srcDir 根）；
  // 次语言键对应 `docs/<次语言>/` 子目录，`link` 取其目录（官方缺省 `/键/`）。
  // 不再写 `[primary]` 键——主语言文件没有子目录，写了也是指向一个空目录。
  const patched = patchLocales(base, {
    root: { label: langLabel(primary), lang: primary },
    [secondary]: {
      label: langLabel(secondary),
      lang: secondary,
      link: `/${secondary}/`,
    },
  });
  if (patched.changed) {
    await writeConfigText(configPath, patched.source);
  }

  await updateWorkspaceUnit(
    configDir(),
    scope.workspace.id,
    (document) => {
      document.i18n = { ...document.i18n, enabled: true };
    },
    deps.now?.() ?? new Date(),
    warn,
  );

  return {
    kind: 'success',
    text: [
      `已把 ${project.root} 的文档切换为多语言结构（主语言 ${primary} 留在 ${project.docsRoot}/ 根，次语言 ${secondary} 目录 ${project.docsRoot}/${secondary}/）。`,
      moved.length > 0
        ? `已移动 ${moved.length} 个次语言文档到 ${project.docsRoot}/${secondary}/：${moved.join('、')}`
        : `${project.docsRoot}/ 根下没有带 ${secondary} 后缀的次语言文档需要移动。`,
      skipped.length > 0
        ? `目标目录已存在同名文件，未覆盖：${skipped.join('、')}`
        : '',
      patched.changed
        ? `locales 配置已写入：${configPath}`
        : `locales 未改动：${patched.note ?? '配置里已有 locales 块'}`,
      '注意：相对链接可能失效；次语言内容翻译仍需 agent 后续完成（引导里已写明多语言写作约定）。',
    ]
      .filter((line) => line.length > 0)
      .join('\n'),
  };
}

/**
 * 解析目标语言列表。
 *
 * @param root 项目根（用于探测项目语言）。
 * @param invocation 命令调用上下文。
 * @returns 语言列表（主语言在前）。
 */
async function resolveLanguages(
  root: string,
  invocation: CommandInvocationFace,
): Promise<string[]> {
  const argument = readCommandArgument(invocation);
  if (argument !== undefined) {
    const parsed = argument
      .split(/[,\s]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    if (parsed.length >= 2 && parsed.every((item) => LANG_RE.test(item))) {
      return parsed;
    }
    return [];
  }
  const detected = await detectProjectLang(root);
  const primary = detected;
  const secondary = detected === 'zh' ? 'en' : 'zh';
  return [primary, secondary];
}

/**
 * 判断路径是否存在。
 *
 * @param path 路径。
 * @returns 是否存在。
 */
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
