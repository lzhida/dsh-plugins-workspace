---
'@zhidal/dsh-vitepress': minor
---

新增配置面监听与 vitepress 进程管理（卡 3）

- 新增 `vitepress_serve` 工具（`action=start|stop|status`）：按项目 `mode` 起
  `vitepress dev <docsRoot>`（HMR）或 `vitepress build --watch`（静态重建），
  端口从 5173（dev）/ 4173（preview）起顺延探测，stdout 解析值优先。
  `serve` 不受 `enabled` 限制——`enabled` 只管控听是否激活。
- 新增配置面监听：只在工作区 `enabled` 为 true 时监听
  `<docsRoot>/.vitepress/config.{mts,ts,js,mjs}` 与 `.vitepress/theme/` 浅层，
  变化时提示「配置已改动，建议 vitepress_serve 在线验证」。
  **md 变化明确忽略**——静态站更新 md 就是更新文档内容，不需要任何进程。
- 监听双路径：优先宿主 `ctx.fs.watch`（软取，每次调用重新取；provider 不支持
  即降级），不支持时轮询（`setTimeout` 自续期 + `unref`，800ms）；变更防抖
  300ms 且同一轮合并去重。
- 生命周期安全：子进程经 `ctx.effect` 登记，卸载时清理函数返回 Promise，
  cordis 会 await 整树 kill 完成（Windows `taskkill /T /F` 兜底），不留孤儿
  vitepress 进程；监听启动与卸载的竞态也已封堵（取消后不再起监听）。
- 多工作区作用域：`start` / `stop` / `status` 都校验 `root` 属于当前会话所属
  工作区，跨工作区返回 `notInWorkspace`；`status` 缺省只列本工作区进程。
- 工具数 3 → 4，四处登记（`index.ts` / README / `docs/bundle-architecture.md` /
  契约测试）已同步。
