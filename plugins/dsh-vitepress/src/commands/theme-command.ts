/**
 * 「修改现有文档风格」命令（卡 4 命令面第一条）。
 *
 * 语义：**换主题**——写 `.vitepress/theme/index.ts` 入口文件（VitePress 官方
 * 接法；config.mts 的 `theme` 键不存在，见 MUST-FIX 2）+ 同步工作区配置单元的
 * `defaultTheme`（面板里的主题选择器读它，两边永远一致，不双写）。
 *
 * 确认机制：用户没在命令行显式给主题名时，命令自己向用户弹确认卡
 * （`src/commands/ask.ts` 说明为什么是插件自己弹而不是让模型弹）。用户
 * 拒绝或宿主没有交互面 ⇒ **中止，不改任何文件**。
 *
 * 只换主题，不动文档正文；用户其实只想调局部样式时，引导文本会提示走
 * 主题入口文件里的自定义 CSS。
 *
 * @module dsh-vitepress/commands/theme-command
 */
import type { Context } from '@deepseek-ai/cordis';

import { resolveConfigDir, updateWorkspaceUnit } from '../store.ts';
import { askUser } from './ask.ts';
import {
  readConfigText,
  renderThemeEntry,
  themeEntryPath,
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

/** 主题命令依赖。 */
export interface ThemeCommandDeps extends CommandScopeDeps {
  /** 当前时刻（测试可注入）。 */
  now?: () => Date;
}

/** 选项文案：内置默认主题。 */
const OPTION_DEFAULT_THEME = 'default（VitePress 内置默认主题）';

/** 选项文案：换成别的主题。 */
const OPTION_OTHER_THEME = '其它主题（下一条消息里写主题包名）';

/**
 * 运行主题命令。
 *
 * @param ctx cordis 上下文。
 * @param invocation 命令调用上下文。
 * @param deps 依赖。
 * @returns 命令结果。
 */
export async function runThemeCommand(
  ctx: Context,
  invocation: CommandInvocationFace,
  deps: ThemeCommandDeps = {},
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

  const argument = readCommandArgument(invocation);
  let theme: string | undefined = argument;
  if (theme === undefined) {
    const answer = await askUser(
      ctx,
      'vitepress-theme',
      `要把 ${project.root} 的主题切换成哪一个？`,
      [{ label: OPTION_DEFAULT_THEME }, { label: OPTION_OTHER_THEME }],
      invocation.signal,
    );
    if (answer.kind === 'declined') {
      return { kind: 'success', text: '已取消，未做任何改动。' };
    }
    if (answer.kind === 'unavailable') {
      return {
        kind: 'error',
        text: `无法询问确认（${answer.reason}）已中止、未做任何改动。请显式带上主题名：/vitepress-theme <主题包名>。`,
      };
    }
    const picked = answer.selected[0] ?? '';
    if (picked === OPTION_DEFAULT_THEME) {
      theme = 'default';
    } else {
      const named = await askUser(
        ctx,
        'vitepress-theme-name',
        '请写出目标主题包名（例如 @vuepress/theme-default）：',
        undefined,
        invocation.signal,
      );
      if (named.kind === 'declined') {
        return { kind: 'success', text: '已取消，未做任何改动。' };
      }
      if (named.kind === 'unavailable') {
        return {
          kind: 'error',
          text: `无法询问确认（${named.reason}）已中止、未做任何改动。请显式带上主题名：/vitepress-theme <主题包名>。`,
        };
      }
      theme = (named.selected[0] ?? '').trim();
      if (theme.length === 0) {
        return {
          kind: 'error',
          text: '没有拿到主题包名，已中止、未做任何改动。请显式带上主题名：/vitepress-theme <主题包名>。',
        };
      }
    }
  }

  // V2 评审 MUST-FIX 2：VitePress v1 的 config 没有 `theme` 键，写进去会被
  // 静默忽略。社区主题走 `.vitepress/theme/index.ts` 入口文件（官方约定）。
  const entryPath = themeEntryPath(project.root, project.docsRoot);
  const existingEntry = await readConfigText(entryPath);
  if (existingEntry !== null) {
    return {
      kind: 'error',
      text: [
        `${entryPath} 已存在，未改动。`,
        '这个入口文件可能已有你的自定义主题/CSS 扩展，命令不覆盖它。',
        '要换主题请手工改该文件的第一行 import（或先删掉它再跑本命令）。',
      ].join('\n'),
    };
  }
  await writeConfigText(entryPath, renderThemeEntry(theme));

  await updateWorkspaceUnit(
    configDir(),
    scope.workspace.id,
    (document) => {
      document.defaultTheme = theme;
    },
    deps.now?.() ?? new Date(),
    warn,
  );

  const extra =
    theme === 'default'
      ? ''
      : '\n社区主题需要自行安装对应依赖（本插件不自动安装依赖）。';
  return {
    kind: 'success',
    text: [
      `已把 ${project.root} 的主题入口切换为 ${theme}。`,
      `入口文件：${entryPath}`,
      `工作区配置单元的 defaultTheme 也已同步为 ${theme}（面板主题选择器读它）。${extra}`,
      '注意：VitePress 的 config.mts 没有 theme 键，主题只能通过 theme/index.ts 入口加载——这是官方约定。',
      '改完需要重启 dev 服务才生效：先 vitepress_serve stop 再 start。',
      '提示：如果只是想调局部样式，优先改该入口文件里引入的自定义 CSS，不必换主题。',
    ].join('\n'),
  };
}
