/**
 * dsh-vitepress 插件入口（Host 插件行）。
 *
 * 系列全景（10 卡）：
 *   卡1 骨架 + 检测纯函数（本卡）→ 卡2 store + 项目工具 → 卡3 监听 + 进程
 *   → 卡4 引导 + 面板 → 扩1 会话结束钩子 → 扩2 官方能力对齐
 *   → 补A 构建闸门 → 补B 骨架导航 → 扩3 知识桥接 → 卡5 e2e 收口。
 *
 * 工具数口径（三处登记保持一致，卡5 收录第四处 docs）：
 *   - 卡1（本卡）：**0 个工具**——只落包骨架与检测纯函数；
 *   - 卡2：3 个（vitepress_project_add / remove / list）；
 *   - 卡3：+1（vitepress_serve）= 4；
 *   - 卡4：+2（vitepress_detect / vitepress_init）= 6；
 *   - 补A：+1（vitepress_build）= 7；
 *   - 扩3：+2（vitepress_wiki_search / vitepress_wiki_read）= **9（终态）**。
 *   TODO(卡2)：本卡 TOOL_COUNT 为 0，卡2 落地三个项目工具时同步改为 3，
 *   并在本注释、README.md 与契约测试（src/index.test.ts）三处同步该数字；
 *   卡5 再补 docs/plugins/dsh-vitepress/index.md 这第四处。
 *
 * 副作用纪律：一切副作用（事件监听、定时器、子进程、监听器）都必须经
 * ctx.effect 登记，其返回的清理函数由 cordis 在插件卸载时调用。
 *
 * @module dsh-vitepress
 */
import type { Context } from '@deepseek-ai/cordis';

export { detectVitePressProject, parseVitepressScript } from './detect.ts';
export type {
  DetectConfidence,
  DetectFs,
  DetectHints,
  DetectResult,
  DetectSignal,
  ProjectKind,
} from './detect.ts';

/** 插件标识（必须与 cordis.patch.yml 的插件行 id 一致）。 */
export const name = 'dsh-vitepress';

/**
 * 本卡注册的工具数（卡1 尚未注册任何工具，见文件头工具数口径）。
 *
 * 契约测试与 README 登记同一常量，避免数字漂移。
 */
export const TOOL_COUNT = 0;

/**
 * 依赖注入：宿主工具注册面。
 *
 * 卡1 只做骨架与检测纯函数，但工具面在卡2 起就要用，提前声明 inject
 * 可让 apply 在 ctx.tools 就绪后才执行（与 dsh-open-design 同款）。
 * `tools` 是宿主恒有的基础服务，声明它不会像 webServer 那样把插件在
 * 非 web profile 下停摆。
 */
export const inject: string[] = ['tools'];

/**
 * 插件装配。
 *
 * @param ctx cordis 上下文（tools 已就绪）。
 */
export function apply(ctx: Context): void {
  console.log(`[${name}] plugin loaded (${TOOL_COUNT} tools)`);

  // 卡1 无副作用需要登记（无监听器、无定时器、无子进程）。
  // 卡3 起：配置面监听器与 vitepress 子进程句柄在此经 ctx.effect 登记，
  // 清理函数可返回 Promise，cordis 会 await（先例 dsh-open-design/src/index.ts）。
  ctx.effect(() => {
    return () => {
      // 卡1 无需清理。
    };
  });
}
