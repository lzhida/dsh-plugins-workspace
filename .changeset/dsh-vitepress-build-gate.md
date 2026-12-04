---
'@zhidal/dsh-vitepress': minor
---

补A：文档构建与发布闸门，新增第 7 个工具 `vitepress_build`。

`action=build` 对当前工作区已登记的项目跑一次 `vitepress build <docsRoot>`——
一次性执行，**绝不带 `--watch`**（常驻是 `vitepress_serve` 的活）。返回
`ok` / `outDir`（默认 `<docsRoot>/.vitepress/dist`）/ `durationMs` / `warnings` /
`deadLinks` / `errors` / `exitCode` / `stderrTail`；失败时额外给四条常见原因
（VitePress 版本不匹配、配置语法错误、资源缺失、依赖未安装）。

`action=clean` 只删 `<docsRoot>/.vitepress/dist` 与 `<docsRoot>/.vitepress/cache`
两个固定目标，绝对路径、`..` 越界与其他路径一律拒绝；`removed` 列本次**真删掉**
的，`absent` 列本次范围内**本来就不存在**（没被删也没被触碰）的，`skipped` 列因
不在本次范围内**完全没被触碰**的产物。

构建前做一轮**只告警不阻断**的源码级预检：base 首尾斜杠、favicon/head、
lang/locales、首页 `layout: home` 缺 hero、多页缺 sidebar、以及
`vercel.json` / `netlify.toml` / `.github/workflows` 部署路径提示。

生命周期：默认超时 5 分钟（`timeoutMs` 可覆盖），超时/取消会杀掉**整棵进程树**
（Windows `taskkill /T /F`、POSIX 进程组）；构建管理器在插件级共享，卸载时经
`ctx.effect` 统一 `stopAll()`，不留孤儿进程。`root` 必须是调用会话所属工作区里
已登记的项目，跨工作区返回 `notInWorkspace`；显式构建不受 `enabled`（配置面监听
开关）限制；vitepress 未安装时明确报告 `dependencyMissing` 并给出
`pnpm add -D vitepress`。

工具数 6 → 7。
