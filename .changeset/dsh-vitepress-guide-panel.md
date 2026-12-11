---
'@zhidal/dsh-vitepress': minor
---

新增引导链路与侧栏配置面板（卡 4）

- 新增 `vitepress_detect` 工具：按工作区检测是否为 VitePress 项目，首检状态
  （`probed`）落工作区单元，同一工作区重复调用直接回缓存不重复读盘；
  `force: true` 可强制重检。
- 新增 `vitepress_init` 工具：按项目上下文初始化文档站骨架——`index.md`、
  `.vitepress/config.mts`、`package.json` 的 `vitepress` 依赖与三条脚本。
  **幂等**：已有 `.vitepress/` 或已有 `docs:dev` 脚本时拒绝覆盖并返回现状，
  `force: true` 才允许覆盖配置（`index.md` 永不覆盖）。不自动装依赖，只给
  `installHint`；社区主题只在提示里说明需自行安装。
- 新增 system-prompt 引导 section（`dsh-vitepress-guide`）：仅当「当前项目不是
  文档站 + 该工作区未登记项目 + 该工作区未问过创建」三条同时成立时提示一次。
  `systemPrompt` 是插件级依赖（`inject: ['tools', 'systemPrompt']`），宿主
  `tools` 服务自身就依赖它，故不增加不可用风险；运行时仍留一道防御，读服务
  抛错时只告警、工具面不受影响。section 内含一条检索纪律：需要项目细节时先
  `vitepress_wiki_search` 定位、再 `vitepress_wiki_read` 取正文（索引是导航
  不是全文；两个检索工具由扩 3 落地）。
- 新增侧栏配置面板（client 半区 React 组件 + host 半区四条同源路由
  `/dsh-vitepress/{workspaces,state,settings,serve}`）：登记项目按工作区过滤、
  进程状态与起停、`enabled` / `defaultTheme` / `i18n` / 知识桥接三开关。
  面板只写 `knowledge.*` 等设置面，不碰 `probed` / `askedCreate` / `projects`。
  `webServer` 软取，服务缺席时面板降级、插件照常装载（因此插件行仍**不**声明
  `inject: [webServer]`）。面板样式只用 `--dsw-alias-*` token，不用 iframe。
- 新增两条斜杠命令 `vitepress-theme`（改主题风格）与 `vitepress-i18n`（切多
  语言）：宿主命令语义不把命令送进模型、返回值直接进 UI，所以命令自己调
  `ctx.userQuestions.ask()` 弹确认卡并在命令内完成确定性改造（改 `theme`
  字段 / 搬文档 + 写 `locales`）；取消与「无交互面」都中止且不写文件。插件不
  注册同名 `ask_user_question` 工具（直接用 `userQuestions` 服务）。命令数独立
  登记，不计入 `TOOL_COUNT`。
- 工具数 4 → 6，四处登记（`index.ts` / README / `docs/bundle-architecture.md` /
  契约测试）已同步；终态目标 9（补A + 扩3）。
