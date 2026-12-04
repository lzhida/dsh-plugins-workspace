/**
 * system-prompt 引导 section（卡 4）。
 *
 * ## 为什么用 section 而不是工具描述
 *
 * 工具描述只在「模型决定要不要调这个工具」时才被读到，而引导链路要求的是
 * 「agent 首次触达工作区项目时**主动**想到检测」——这是行为准则，必须常驻
 * 上下文。section 正是为此存在（先例 `plugins/dsh-kanban-mode/src/entries/board-context.ts:60-64`）。
 *
 * ## 措辞纪律（卡面「引导措辞避免打扰」）
 *
 * 引导文案必须自带刹车：只在「本工作区非文档项目 + 未登记 + 尚未问过」三条
 * 同时成立时提示一次。文案里显式写出这三条，避免 agent 把它读成「每次都要问」。
 *
 * ## 与扩 3 的分工
 *
 * 本 section **不含**知识索引正文（那是扩 3 的职责，它会把索引自动注入本轮
 * 上下文）。这里只放一条检索指引：需要项目细节时先 search 再 read。重复塞
 * 正文会双重占用上下文。
 *
 * @module dsh-vitepress/prompt/section
 */
import type { Context } from '@deepseek-ai/cordis';
// 类型增强导入（编译期消失，运行时零 import）：把 systemPrompt 服务并入
// cordis 的 Context 类型，才能直接写 ctx.systemPrompt.section(...).
import type {} from '@deepseek-ai/dsh-system-prompt';

/** section 名（唯一，重复注册会抛错）。 */
export const SECTION_NAME = 'dsh-vitepress-guide';

/**
 * section 排序位。
 *
 * 取 `TOOL_WRITE`（1200）之后、`TOOL_GLOB`（1400）之前的位置并不合适——
 * 那是工具说明区。引导属于「行为准则」，应与 `PLAN_POLICY`(500) /
 * `TEAM_POLICY`(600) 同区。这里取 700：在团队策略之后、工具说明之前。
 */
export const SECTION_ORDER = 700;

/**
 * 引导正文。
 *
 * 纯静态文本（不随工作区变化）：section 在 `apply` 期注册一次，而 `apply`
 * 没有会话上下文，拿不到「当前是哪个工作区」。按工作区裁剪留给工具调用时
 * 判定（`vitepress_detect` 自己查首检状态）。
 */
export const SECTION_TEXT = `## 文档站（dsh-vitepress）

本工作区若是一个需要对外文档的项目，可以用 dsh-vitepress 建站并在线验证。

**何时主动介入**：仅当你首次在本工作区处理「文档 / README / 站点」相关任务时。
三个条件同时成立才提示用户一次，任一不成立就安静跳过：
1. 本工作区当前没有 VitePress 站点；
2. 该工作区没有已登记的项目（\`vitepress_project_list\` 为空）；
3. 该工作区尚未就建站询问过用户（\`vitepress_detect\` 会告知）。

**引导链路**：
1. 先 \`vitepress_detect\`（可传 hints：\`docsRoot\` 覆盖默认 docs、\`packageDirs\`
   覆盖 monorepo 子包）。它会返回检测结果与首检状态；已检测过时直接返回缓存，
   不要重复调用。
2. 若判定无站点且用户尚未被问过，用 \`ask_user_question\` 问一次「要不要建站」。
   **问过之后**再调 \`vitepress_detect\` 并传 \`markAsked: true\` 置位，此后同一
   工作区不再询问。用户拒绝就到此为止，不要反复劝。
3. 用户同意后调 \`vitepress_init\`（可传 \`docsRoot\` / \`title\` / \`appearance\` /
   \`lastUpdated\` / \`titleTemplate\` / \`favicon\` / \`sections\`）。它按分节写多个
   页面（默认 getting-started / guide / reference / api / faq / changelog）、
   首页 \`index.md\`（home 布局）、\`.vitepress/config.mts\`（\`defineConfig\` + 最小
   \`themeConfig\`，nav/sidebar 由目录扫描推断）与 \`package.json\` 的三个文档
   脚本，**但不装依赖**——按返回体的 install 提示让用户先跑 install。站点
   title/description 自动取 \`package.json\`，不必手填。
4. 需要在线看一眼时调 \`vitepress_serve\`（\`action: start\`）。这是手动动作，
   不要自作主张常驻起进程。

**先读项目再选参数**：调 \`vitepress_init\` 前先看清项目架构——非标准文档目录
要传 \`docsRoot\`（VitePress 会以它为站点根），已有 i18n 结构要按现有语言组织。
不要默认「docs/ 就是文档目录」。（monorepo 子包线索通过 \`vitepress_detect\`
的 \`hints.packageDirs\` 传入检测，init 本身不收这个参数。）

**布局是 frontmatter、不是配置**：\`layout\` 是**页面 frontmatter 字段**，可选
\`doc\`（默认，普通文档页）/ \`home\`（落地页，可配 \`hero\` 与 \`features\`）/
\`page\`（不套默认样式，做完全自定义页面时用）。它**不是** site config 的顶层
字段——想「全局设一下布局」而去改 \`config.mts\` 是错的，写了会被静默忽略。

**按项目语境选骨架**：\`sections\` 不是越多越好——库/SDK 用 getting-started +
guide + reference + api + changelog；应用类项目加 faq 更实用；只有几篇说明的
小工具就只传 \`sections: ["guide"]\`（首页 hero 主按钮会自动回落到 \`/guide/\`）。
已存在的文件一律跳过并在返回体 \`skipped\` 里列出，重复 init 不覆盖用户正文；
根目录有 \`README.md\` 时首页改为收编 README 正文（\`homeSource: "README.md"\`，
原文件不改动，相对图片路径会在 \`homeWarnings\` 里提示）。

**需要官方口径时查这几页**（不要凭记忆写配置）：
- \`vitepress.dev/zh/reference/site-config\`：title/description/lang/base/head/
  appearance/lastUpdated/srcDir/outDir 与构建钩子；
- \`/zh/reference/frontmatter-config\`：\`layout\` 三值语义；
- \`/zh/reference/default-theme-config\`：nav/sidebar/outline/socialLinks/
  lastUpdated 的结构；
- \`/zh/reference/default-theme-home-page\`：hero / features 每项的字段；
- \`/zh/reference/default-theme-layout\`：默认主题里 \`layout: doc/home/page\`
  三者的实际渲染差异（想改页面结构先看这页）；
- \`/zh/guide/i18n\`：\`locales\` 的 root 语义（默认语言文件留在根）与目录约定；
- \`/zh/guide/routing\`：root / srcDir / cleanUrls 的真实解析规则。

**写作前先取项目约定**：更新文档前调 \`vitepress_project_list\` 取该项目的
\`customContext\`——\`notes\` 是写作约束（必须遵守），\`files\` 是要读的补充上下文
（读取失败要报错，不要跳过）。这让文档贴合项目自身约定，而不是通用模板。

**需要项目细节时先检索再取正文**：调 \`vitepress_wiki_search\` 定位条目——知识索引
是**导航**不是全文，搜到命中项后再调 \`vitepress_wiki_read\` 取那一篇的正文。不要
把索引当全文读，也不要凭索引标题猜内容。知识索引由扩 3 自动注入本轮上下文，
本 section 不重复贴正文。

**改配置才需要在线验证**：静态站更新 md 文件本身就是文档内容更新，写完即生效，
不需要任何进程。只有 VitePress **配置**改动才值得起 \`vitepress_serve\` 看一眼。`;

/** systemPrompt 服务的最小结构面（类型增强已在文件头引入）。 */
interface SystemPromptFace {
  section(section: {
    name: string;
    order: number;
    text: string;
    interpolate?: boolean;
  }): () => void;
}

/**
 * 注册引导 section。
 *
 * 依赖注入：插件 `inject` 声明了 `'systemPrompt'`（卡面「inject
 * @deepseek-ai/dsh-system-prompt 注册引导 section」）。这条依赖**不增加**
 * 不可用风险——宿主 `tools` 服务自身就 `inject: ['systemPrompt']`
 * （`packages/core/tools/src/index.ts:790`），而本插件已经硬注入 `tools`，
 * 所以 `systemPrompt` 必然随之就绪。
 *
 * 即便如此，运行时仍保留一道防御：读服务本身可能抛（例如在未声明该依赖的
 * 上下文里直读），服务缺失时只告警并跳过 section，绝不把整个插件拖停（引导
 * 链路仍可由工具手动触发）。
 *
 * @param ctx cordis 上下文。
 * @param warn 告警出口。
 * @returns 清理函数（section 的 dispose）；服务不可用时为 undefined。
 */
export function registerGuideSection(
  ctx: Context,
  warn: (message: string) => void,
): (() => void) | undefined {
  let systemPrompt: SystemPromptFace | undefined;
  try {
    systemPrompt = ctx.systemPrompt as unknown as SystemPromptFace | undefined;
  } catch {
    systemPrompt = undefined;
  }
  if (
    systemPrompt === undefined ||
    typeof systemPrompt.section !== 'function'
  ) {
    warn(
      'systemPrompt 服务不可用，跳过引导 section 注册（引导链路仍可用工具手动触发）',
    );
    return undefined;
  }
  try {
    return systemPrompt.section({
      name: SECTION_NAME,
      order: SECTION_ORDER,
      text: SECTION_TEXT,
      // 正文里有 `{{` 形态的说明性文字风险，显式关掉插值以免被当成变量。
      interpolate: false,
    });
  } catch (error) {
    warn(
      `引导 section 注册失败：${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}
