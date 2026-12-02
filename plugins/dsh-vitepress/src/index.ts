/**
 * dsh-vitepress 插件入口（Host 插件行）。
 *
 * 系列全景（10 卡）：
 *   卡1 骨架 + 检测纯函数 → 卡2 store + 项目工具（本卡）→ 卡3 监听 + 进程
 *   → 卡4 引导 + 面板 → 扩1 会话结束钩子 → 扩2 官方能力对齐
 *   → 补A 构建闸门 → 补B 骨架导航 → 扩3 知识桥接 → 卡5 e2e 收口。
 *
 * 工具数口径（四处登记保持一致，卡5 再收录第五处仓库级用户文档）：
 *   - 卡1：0 个工具——只落包骨架与检测纯函数；
 *   - 卡2（本卡）：**3 个工具**——vitepress_project_add / remove / list；
 *   - 卡3：+1（vitepress_serve）= 4；
 *   - 卡4：+2（vitepress_detect / vitepress_init）= 6；
 *   - 补A：+1（vitepress_build）= 7；
 *   - 扩3：+2（vitepress_wiki_search / vitepress_wiki_read）= **9（终态）**。
 *   TODO(卡3)：本卡 TOOL_COUNT = 3，卡3 落地 vitepress_serve 时同步改为 4，
 *   并在本注释、README.md、docs/bundle-architecture.md 与契约测试
 *   （src/index.test.ts）四处同步该数字；卡5 再补
 *   docs/plugins/dsh-vitepress/index.md 这第五处。
 *
 * 副作用纪律：一切副作用（事件监听、定时器、子进程、监听器）都必须经
 * ctx.effect 登记，其返回的清理函数由 cordis 在插件卸载时调用。
 *
 * @module dsh-vitepress
 */
import type { Context } from '@deepseek-ai/cordis';

import {
  createProjectTools,
  PROJECT_TOOL_NAMES,
} from './tools/project-tools.ts';

export { detectVitePressProject, parseVitepressScript } from './detect.ts';
export type {
  DetectConfidence,
  DetectFs,
  DetectHints,
  DetectResult,
  DetectSignal,
  ProjectKind,
} from './detect.ts';
export {
  codeDefaults,
  listProjectsByWorkspace,
  loadWorkspaceUnit,
  resolveConfigDir,
  resolveDshHomeDir,
  resolveSettings,
  resolveUnitPath,
  workspaceUnitFileName,
} from './store.ts';
export type {
  CustomContext,
  KnowledgeConfig,
  ProbedState,
  ProjectMode,
  VitePressProject,
  WorkspaceProjectsGroup,
  WorkspaceSettings,
  WorkspaceUnit,
  WorkspaceUnitDocument,
} from './store.ts';
export { PROJECT_TOOL_NAMES } from './tools/project-tools.ts';

/** 插件标识（必须与 cordis.patch.yml 的插件行 id 一致）。 */
export const name = 'dsh-vitepress';

/**
 * 本卡注册的工具数（见文件头工具数口径）。
 *
 * 契约测试与 README 登记同一常量，避免数字漂移。
 */
export const TOOL_COUNT = 3;

/**
 * 依赖注入：宿主工具注册面。
 *
 * 卡2 起工具面真正落地，必须等 ctx.tools 就绪。`workspaceRegistry` **不**
 * 进 inject——它在工具调用时软取（缺失时工具返回明确错误），硬注入会让
 * 插件在无工作区注册表的宿主形态下整个停摆，连检测纯函数都不可用。
 */
export const inject: string[] = ['tools'];

/**
 * 插件装配。
 *
 * @param ctx cordis 上下文（tools 已就绪）。
 */
export function apply(ctx: Context): void {
  console.log(`[${name}] plugin loaded (${TOOL_COUNT} tools)`);

  ctx.effect(() => {
    const disposers = createProjectTools(ctx).map((tool) =>
      ctx.tools.register(tool),
    );
    console.log(
      `[${name}] registered ${disposers.length} tools: ${PROJECT_TOOL_NAMES.join(', ')}`,
    );
    return () => {
      for (const dispose of disposers) dispose();
    };
  });
}
