---
'@zhidal/dsh-vitepress': minor
---

新增 **@zhidal/dsh-vitepress** 插件包（系列 10 卡的第 1 卡）：dsh 的 VitePress
文档站插件骨架与检测纯函数。包内 `version` 从 `0.0.0` 起算，本 changeset 即
首发声明（`0.0.0` + `minor` → `0.1.0`）。

**检测契约**：`detectVitePressProject(root, fs, hints?)` 综合三路判定信号 +
一路语境信号——依赖声明（三类 deps 含 `vitepress`）、结构（`.vitepress/config.
{mts,ts,js,mjs}` 存在）、脚本（`docs:dev|build|preview` 值反解出 `docsRoot`），
外加 `projectKind`（`vue`/`other`，仅展示不作门槛）。返回体含 `confidence`
与 `signals` 命中明细，是后续卡 4 引导链路的数据面；`hints`（`docsRoot` /
`packageDirs`）让检测适应 monorepo 子包与非标准文档目录，探测范围有界
（只探根、`docs/`、hints 指定处，绝不全树递归）。`projectRoot` 与 `docsRoot`
成对回填——monorepo 子包命中时两者都指向该子包，下游不会按根目录错解。

**接线**：`cordis.patch.yml` 单条 insert 插件行（行 id 与入口 `name` 一致，
不声明硬依赖 inject，避免在无 webServer 的 profile 下停摆），契约测试守护
三符号、装载日志、工具数登记、bundle 接线与依赖策略。文件系统访问经注入
读接口，单测不需要真磁盘。

**工具数**：本卡 **0 个工具**（骨架阶段），卡 2 起逐步增至终态 9 个。
