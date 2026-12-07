---
'@zhidal/dsh-kanban': patch
---

客户端模型目录对齐 DSH 0.2.3 alpha 的 `models` Remote namespace（`v0.2.3-alpha.3` 起目录读取迁到 `remote.models.catalog()`，授权名 `models/catalog`，返回 `ModelCatalog`）：发现链最前新增 alpha 分支，按 `{ ok: true, value }` 解包（兼容 `{ result: { ok: true, value } }` 的旧包法），并把 `groups` 扁平化成 composer 用的 `CatalogRow`，保留 reasoning efforts 的 `id` / `name` / `description` 与 `defaultEffort`。

旧宿主回退全部保留且顺序不变：`ctx.get('modelDirectories')?.catalog?.load()` → `remote.session.modelCatalog()` → `remote.llm.models({})` → `connection.api.llm.models({})` → 插件自有路由 `/dsh-kanban/model-catalog`。任一级抛错、返回失败信封或产出空目录即降级到下一级，全部落空时返回空目录（不抛错）。

运行时行为不变：稳定版宿主上没有 `models` 命名空间，该分支直接跳过，目录来源与此前完全一致；插件自有路由与宿主侧实现（`src/index.ts`）未改。
