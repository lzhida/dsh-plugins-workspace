/**
 * 命令面确认通道（卡 4）。
 *
 * ## 为什么命令自己弹确认卡，而不是让模型弹
 *
 * 卡面两条要求同时成立：
 *
 * 1. 「用户无显式说明时调用 `ask_user_question` 询问确认后再继续」；
 * 2. 硬约束「不得注册同名 `ask_user_question` 工具」（出厂
 *    `@deepseek-ai/dsh-tool-ask-user` 已提供该工具）。
 *
 * 这两条不冲突：出厂工具只是宿主 `ctx.userQuestions` 服务的 model-facing 包装
 * ——宿主 `packages/interaction/tool-ask-user/src/index.ts:81` 直接调
 * `ctx.userQuestions.ask({ questions })`。命令处理器自己就能调同一个服务。
 *
 * 而且**必须**由插件自己发起：宿主 `docs/subsystems/commands.zh.md` 写明命令
 * 「without sending the command to the model」，`CommandResult.text` 直接进 UI，
 * 模型看不到命令处理器返回的文本。既然模型不在这条链路上，确认就只能由
 * 插件自己走同一个 waterfall，用户看到的交互才和工具弹卡一致。
 *
 * ## 契约
 *
 * 宿主 `packages/interaction/user-questions/tests/user-questions.spec.ts:45-50`：
 *
 * ```ts
 * const result = await ctx.userQuestions.ask({
 *   questions: [{ id: 'confirm', question: 'Proceed?', options: [{ label: 'yes' }] }],
 * })
 * // → { answers: [{ id: 'confirm', selected: ['yes'] }] }
 * ```
 *
 * 没有 answerer 时 reject（`UserQuestionError` / `code: 'NO_PROVIDER'`）。
 *
 * `userQuestions` 走**软取**：它是交互面服务，headless 形态（纯 API / 无人
 * 前台）可能没有；取不到时命令降级为「请在命令行显式给出参数」，不阻断。
 *
 * @module dsh-vitepress/commands/ask
 */
import type { Context } from '@deepseek-ai/cordis';

/** 用户问题服务的最小结构面（宿主 `UserQuestionService` 的用得到部分）。 */
export interface UserQuestionsFace {
  ask(request: {
    questions: Array<{
      id: string;
      question: string;
      options?: Array<{ label: string }>;
    }>;
    signal?: AbortSignal;
  }): Promise<{ answers: Array<{ id: string; selected: string[] }> }>;
}

/** 一次询问的结果。 */
export type AskOutcome =
  /** 用户选中了若干项（自由填写题也只有一项）。 */
  | { kind: 'answered'; selected: string[] }
  /** 用户没有作答或明确取消——调用方必须中止，不得当成同意。 */
  | { kind: 'declined' }
  /** 服务不可用（无 answerer / headless 形态）——调用方必须中止并说明原因。 */
  | { kind: 'unavailable'; reason: string };

/**
 * 软取用户问题服务。
 *
 * @param ctx cordis 上下文。
 * @returns 服务面；不可用时返回 undefined。
 */
export function getUserQuestions(ctx: Context): UserQuestionsFace | undefined {
  const service = (ctx as { get?: (key: string) => unknown }).get?.(
    'userQuestions',
  );
  if (
    service === undefined ||
    typeof (service as UserQuestionsFace).ask !== 'function'
  ) {
    return undefined;
  }
  return service as UserQuestionsFace;
}

/**
 * 向用户提一个问题并拿到选择。
 *
 * 约定：**取消与不可用都不算同意**。调用方拿不到 'answered' 时必须中止并
 * 明确告知用户，绝不能「默认继续」——命令要动的是用户的文档。
 *
 * @param ctx cordis 上下文。
 * @param id 问题 id（同一命令内唯一）。
 * @param question 问题正文。
 * @param options 可选项；省略即为自由填写题。
 * @param signal 取消信号。
 * @returns 询问结果。
 */
export async function askUser(
  ctx: Context,
  id: string,
  question: string,
  options?: Array<{ label: string }>,
  signal?: AbortSignal,
): Promise<AskOutcome> {
  const service = getUserQuestions(ctx);
  if (service === undefined) {
    return {
      kind: 'unavailable',
      reason: '宿主没有提供 userQuestions 服务（无前台交互面），无法弹确认卡。',
    };
  }
  try {
    const result = await service.ask({
      questions: [
        options === undefined ? { id, question } : { id, question, options },
      ],
      ...(signal === undefined ? {} : { signal }),
    });
    const answer = result.answers.find((item) => item.id === id);
    const selected = answer?.selected ?? [];
    if (selected.length === 0) return { kind: 'declined' };
    return { kind: 'answered', selected };
  } catch (error) {
    return {
      kind: 'unavailable',
      reason:
        error instanceof Error
          ? `询问失败：${error.message}`
          : `询问失败：${String(error)}`,
    };
  }
}
