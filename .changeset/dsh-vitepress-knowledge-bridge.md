---
'@zhidal/dsh-vitepress': minor
---

扩3：文档知识化桥接，工具数 7 → 9（终态）。

新增两个**恒注册**工具（工具数不随开关漂移）：

- `vitepress_wiki_search`：检索当前工作区的文档知识索引，返回
  `path` / `title` / `summary` / `snippet` / `score`；`topK` 缺省 5，必须正整数。
  排序权重 title 4 / headings 3 / keywords 2 / description 1，同分按 path 升序。
- `vitepress_wiki_read`：按索引命中的 path 取**单篇正文**，返回 `{ path, content }`；
  读前经 `resolveDocsPath` 复核越界（`..`、绝对路径、符号链接逃逸一律拒绝）。

三个开关（面板设置区可改）：`knowledge.enabled` 总闸（默认 false）、`knowledge.exportEnabled`
子开关（默认 false，父关时无效）、`knowledge.tokenBudget`（默认 1200）。

索引只存**导航信息**（`path` / `title` / `description` / `headings` / `keywords` / `updatedAt`），
**不存正文、不存用户事实**；正文只在模型显式 `vitepress_wiki_read` 时才读。
扫描 `docsRoot` 下的 `.md` / `.markdown`，排除 `.vitepress` / `node_modules` / `dist` /
`public` / `.git` 与隐藏目录，不跟随软链，深度 ≤6、单项目 ≤500 篇。独立 md watcher
只认 markdown 扩展名，去抖合并后刷新索引。

系统提示注入 `vitepress:knowledge-index`（order 190，`interpolate:false`）：
**只注入标题 + 路径 + 描述**，正文永不进上下文。宿主 `AssembleContext` 目前不暴露
工作区标识，因此**仅当恰好一个工作区启用总闸时才注入**，0 个或多个一律注入空串，
避免跨工作区泄漏文档清单。

可选导出 `llms.txt` / `llms-full.txt` 到 docs 根：写前校验路径落在 docsRoot 内，
已有同名文件**默认不覆盖**（记 `skipped`）。

工具在总闸关闭时仍注册，执行则明确报错「该工作区未启用知识桥接，请在面板设置区开启」，
而不是用空结果冒充成功。
