/**
 * @zhidal/dsh-guided-goal 入口：注册 `/guided-goal` 斜杠命令。
 *
 * - 命令面走 `inject = ['commands']`（dsh-base 恒挂载）。
 * - goals / userQuestions 是软依赖：在 handler 里按需取用，缺失时由命令
 *   返回明确错误，插件本身不崩、不阻塞加载。
 * - 本包是 TS 源码入口，只支持 `link:` 安装（Node 原生 type-stripping）。
 */

import type { Context } from '@deepseek-ai/cordis';
import { brandString } from '@deepseek-ai/dsh-brand';
import type { CommandDefinitionId } from '@deepseek-ai/dsh-commands';
import type {} from '@deepseek-ai/dsh-commands';
import type {} from '@deepseek-ai/dsh-goal';
import type {} from '@deepseek-ai/dsh-user-questions';
import { executeGuidedGoalCommand } from './command.ts';
import type { GuidedGoalContext } from './command.ts';

/** loader 依赖的插件标识（与 cordis.patch.yml 的行 id 一致）。 */
export const name = 'dsh-guided-goal';

/** 命令面依赖：commands 服务就绪后才调用 apply。 */
export const inject = ['commands'];

/** 插件自有的命令定义标识（客户端据此识别 /guided-goal）。 */
export const definitionId: CommandDefinitionId =
  brandString<CommandDefinitionId>('@zhidal/dsh-guided-goal');

/** 命令名（不含前导斜杠）。 */
export const COMMAND_NAME = 'guided-goal';

/** 命令描述（发现面板展示）。 */
export const COMMAND_DESCRIPTION =
  '通过结构化访谈把需求写成 5 段可验证目标契约，并交给 dsh 内置 goal 子系统执行';

/** 命令输入提示（占位文案）。 */
export const COMMAND_HINT =
  '可选：一句话目标；或直接粘贴 5 段契约（## Objective / ## Success criteria / ## Verification / ## Boundaries / ## Stop conditions），已含 5 段时跳过访谈';

/** 安装插件：注册 /guided-goal，并在卸载时反注册。 */
export function apply(ctx: Context): void {
  console.log(`[${name}] plugin loaded`);
  ctx.effect(() =>
    ctx.commands.register({
      definitionId,
      name: COMMAND_NAME,
      description: COMMAND_DESCRIPTION,
      input: { hint: COMMAND_HINT },
      handler: (invocation) =>
        executeGuidedGoalCommand(
          ctx as unknown as GuidedGoalContext,
          invocation,
        ),
    }),
  );
}
