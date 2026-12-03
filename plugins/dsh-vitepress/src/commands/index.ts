/**
 * 命令面（卡 4 增补③④）：面向人的斜杠命令注册。
 *
 * ## 命令 vs 工具
 *
 * `ctx.commands` 是**面向人的命令注册表**（用户敲 `/xxx`），与 `ctx.tools`
 * 的模型工具面是两套东西，命令数**不混入工具数登记**（卡面明确口径）。
 *
 * ## 命令结果去哪儿
 *
 * 宿主 `docs/subsystems/commands.zh.md` 写明：命令「without sending the
 * command to the model」，`CommandResult.text` 直接呈现给 UI。所以：
 *
 * - 命令**不**依赖模型来干活：本插件自己做确认、自己做改动；
 * - 命令**不**注册同名 `ask_user_question` 工具（硬约束，出厂
 *   `@deepseek-ai/dsh-tool-ask-user` 已提供），而是直接用同一个宿主服务
 *   `ctx.userQuestions` 弹确认卡（见 `src/commands/ask.ts`）；
 * - 命令**不**抛异常给宿主：所有失败都收敛成 `{ kind: 'error', text }`，
 *   用户在 UI 里能直接读到原因。
 *
 * ## 两条命令都是「破坏性结构变更」，必须先确认
 *
 * - 「修改现有文档风格」会改全站主题；
 * - 「现有文档切换多语言」会把扁平目录重排成 `zh/` + `en/` 结构。
 *
 * 用户拒绝或宿主没有交互面 ⇒ **中止，一个字节都不动**。
 *
 * @module dsh-vitepress/commands
 */
import type { Context } from '@deepseek-ai/cordis';

import { createNodeGitRunner } from '../autoupdate/changes.ts';
import {
  createUpdateDelivery,
  type SubagentFace,
} from '../autoupdate/delivery.ts';
import { runI18nCommand, type I18nCommandDeps } from './i18n-command.ts';
import { CommandError, type CommandOutcome } from './scope.ts';
import { runThemeCommand, type ThemeCommandDeps } from './theme-command.ts';
import {
  runUpdateDocsCommand,
  UPDATE_DOCS_COMMAND,
  UPDATE_DOCS_COMMAND_DESCRIPTION,
  type UpdateCommandDeps,
} from './update-command.ts';

/** 「修改现有文档风格」命令名（不带斜杠）。 */
export const COMMAND_THEME = 'vitepress-theme';

/** 「现有文档切换多语言」命令名（不带斜杠）。 */
export const COMMAND_I18N = 'vitepress-i18n';

/** 「手动更新文档」命令名（不带斜杠，扩 1）。 */
export const COMMAND_UPDATE_DOCS = UPDATE_DOCS_COMMAND;

/** 本卡注册的命令名（顺序即注册顺序）。 */
export const COMMAND_NAMES = [
  COMMAND_THEME,
  COMMAND_I18N,
  COMMAND_UPDATE_DOCS,
] as const;

/** 主题命令在命令面板里的描述。 */
export const THEME_COMMAND_DESCRIPTION =
  '修改现有文档的主题风格（会先询问确认；社区主题需自行安装依赖）';

/** 多语言命令在命令面板里的描述。 */
export const I18N_COMMAND_DESCRIPTION =
  '把现有文档切换为多语言结构（破坏性变更，会先询问确认）';

/** 命令注册面（软取的最小结构面）。 */
interface CommandRuntimeFace {
  register(definition: {
    name: string;
    description: string;
    handler: (invocation: unknown) => CommandOutcome | Promise<CommandOutcome>;
  }): () => void;
}

/** 命令面依赖（测试可注入）。 */
export interface CommandDeps
  extends ThemeCommandDeps, I18nCommandDeps, Partial<UpdateCommandDeps> {}

/** 软取子代理运行时面（扩 1 的执行体需要活体父 agent 才能起子代理）。 */
function resolveSubagents(ctx: Context): SubagentFace | undefined {
  const service = (ctx as { get?: (key: string) => unknown }).get?.(
    'subagents',
  );
  if (
    service === undefined ||
    typeof (service as SubagentFace).start !== 'function'
  ) {
    return undefined;
  }
  return service as SubagentFace;
}

/**
 * 把内部异常收敛成命令结果（宿主只认 success / error 两种结果）。
 *
 * @param error 异常。
 * @returns 命令结果。
 */
function toOutcome(error: unknown): CommandOutcome {
  if (error instanceof CommandError) {
    return { kind: 'error', text: error.message };
  }
  return {
    kind: 'error',
    text: `命令执行失败：${error instanceof Error ? error.message : String(error)}`,
  };
}

/**
 * 注册两条命令。
 *
 * `commands` 走**软取**：宿主形态可能没有命令面（headless / 纯 API），
 * 硬注入会让整个插件停摆。取不到就跳过并告警，工具面不受影响。
 *
 * @param ctx cordis 上下文。
 * @param warn 告警出口。
 * @param deps 依赖（测试可注入）。
 * @returns 清理函数数组（服务不可用时为空数组）。
 */
export function registerCommands(
  ctx: Context,
  warn: (message: string) => void,
  deps: CommandDeps = {},
): Array<() => void> {
  const commands = (ctx as { get?: (key: string) => unknown }).get?.(
    'commands',
  ) as CommandRuntimeFace | undefined;
  if (commands === undefined || typeof commands.register !== 'function') {
    warn('commands 服务不可用，跳过命令面注册（工具面不受影响）');
    return [];
  }
  const disposers: Array<() => void> = [];
  const updateDeps: UpdateCommandDeps = {
    ...deps,
    git: deps.git ?? createNodeGitRunner(),
    deliver:
      deps.deliver ??
      createUpdateDelivery({
        // 取值函数而非对象：`subagents` 是 async provider，apply 期可能还没就绪。
        subagents: () => resolveSubagents(ctx),
        warn,
      }),
  };
  try {
    disposers.push(
      commands.register({
        name: COMMAND_THEME,
        description: THEME_COMMAND_DESCRIPTION,
        handler: async (invocation: unknown): Promise<CommandOutcome> => {
          try {
            return await runThemeCommand(ctx, invocation as never, deps);
          } catch (error) {
            return toOutcome(error);
          }
        },
      }),
    );
    disposers.push(
      commands.register({
        name: COMMAND_I18N,
        description: I18N_COMMAND_DESCRIPTION,
        handler: async (invocation: unknown): Promise<CommandOutcome> => {
          try {
            return await runI18nCommand(ctx, invocation as never, deps);
          } catch (error) {
            return toOutcome(error);
          }
        },
      }),
    );
    disposers.push(
      commands.register({
        name: COMMAND_UPDATE_DOCS,
        description: UPDATE_DOCS_COMMAND_DESCRIPTION,
        handler: async (invocation: unknown): Promise<CommandOutcome> => {
          try {
            return await runUpdateDocsCommand(
              ctx,
              invocation as never,
              updateDeps,
            );
          } catch (error) {
            return toOutcome(error);
          }
        },
      }),
    );
  } catch (error) {
    // 半注册比没注册更糟：已注册的必须回滚。
    for (const dispose of disposers) dispose();
    warn(
      `命令面注册失败：${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
  return disposers;
}
