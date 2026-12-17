/**
 * dsh-llm-fallback system-prompt section(0.7.0 起:路由组是唯一机制)。
 *
 * 给 agent 看的协议说明:
 * - 模型选择器里的"路由组"是一个虚拟 provider:组内成员失败时适配器在
 *   单次请求内透明切换,agent 完全无感知;
 * - 切换只发生在首个内容块产出之前;已产出内容后的失败原样上抛;
 * - 全部成员失败时用户会看到错误信息(代码级契约,与 prompt 无关);
 * - 模型不应主动配置或模拟路由组(由用户在 settings 里设置)。
 *
 * order=2970(PLUGIN 类档位,与宿主 dsh-kanban 2950 等 section 同档)。
 * 文本不含 `{{var}}`,适配 dsh renderPrompt 严格校验。
 */

import type { PromptSection } from '@deepseek-ai/dsh-system-prompt';

/** section 名(全局唯一;dsh 重复注册会抛,故用包名空间)。 */
export const PROTOCOL_SECTION_NAME = 'tool:llm-fallback';

/** section order:PLUGIN 类档位(2970)。 */
export const PROTOCOL_SECTION_ORDER = 2970;

const MODEL_FALLBACK_PROTOCOL_TEXT = `A host-level plugin (\`dsh-llm-fallback\`) exposes model route groups: a group is a virtual provider whose members are tried in order within a single request. When a member fails with a transient error, the adapter transparently switches to the next member before anything reaches you.

## What this means for you

- **You do not need to handle transient model failures.** RATE_LIMIT, QUOTA, ACCOUNT_QUOTA, CONTEXT_WINDOW_EXCEEDED, EMPTY_RESPONSE, SERVER, TIMEOUT, TRANSPORT (connection failures such as "Connection error."), UNSUPPORTED_REASONING_EFFORT (the current member cannot run the requested reasoning effort) — all of these are recovered within the same request by switching to the next group member. Treat them as if they did not happen.
- **You do not pick the member.** The user configures groups and their member order at the host level; the session only ever sees the group as one model. You do not call any tool to switch models, and there is no tool exposed by this plugin.
- **If every member of the group fails**, the error reaches the loop normally. Report it to the user as you would any other terminal error — the group has been exhausted; there is nothing more to retry.
- **Failure codes that are NOT in the whitelist** (for example INVALID_CREDENTIAL, INVALID_ARGS) bypass the group and surface immediately. Those are user/configuration problems, not transient outages.

## What you should NOT do

- Do not invent model-switching mechanisms. Groups and members are configured at the host level.
- Do not retry "by hand" on a group-internal failure — the adapter already moved to the next member. Repeated retries on the same call waste budget.
- Do not mention the route groups in user-facing replies unless the user explicitly asks. They are an implementation detail of resilience, not a feature to be advertised.

## Limits

- Switching only happens before the first content chunk is produced. A failure after output has begun surfaces unchanged (partial output cannot be rolled back), and the session may retry the request as a whole.
- **Recently failed members enter a short cooldown.** Subsequent requests skip a cooling member and start from the next healthy one (each session also sticks to its last successful member while it stays healthy); when the window expires the member automatically returns to its priority position and is re-verified. Recognized usage-quota exhaustion cools until the reported reset time or a longer quota tier; repeated failures escalate the window exponentially, with a quiet observation period meaning recovery. Cooldown is an efficiency optimization only: if every member is cooling, the group falls back to its configured order rather than giving up.
- The adapter never modifies the request contents, only which member (provider/model) serves it. Token budgets, tools, and prompts are preserved; per-member reasoning-effort / output-cap overrides configured by the user apply as-is.
- The provider/model recorded on the request is the group's virtual identity; the member that actually served it is visible in the host's status panel, not in the conversation.
`;

/** 构造 PromptSection(供 ctx.systemPrompt.section() 注册)。 */
export function modelFallbackSection(): PromptSection {
  return {
    name: PROTOCOL_SECTION_NAME,
    order: PROTOCOL_SECTION_ORDER,
    text: MODEL_FALLBACK_PROTOCOL_TEXT,
  };
}
