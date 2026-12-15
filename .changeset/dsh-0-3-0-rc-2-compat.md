---
'@zhidal/dsh-anytype': minor
'@zhidal/dsh-decision': minor
'@zhidal/dsh-kanban': minor
'@zhidal/dsh-kanban-bundle': minor
'@zhidal/dsh-kanban-mode': minor
'@zhidal/dsh-llm-fallback': minor
'@zhidal/dsh-open-design': minor
'@zhidal/dsh-patent': minor
'@zhidal/dsh-victauri': minor
'@zhidal/dsh-vitepress': minor
---

宿主兼容下限抬到 DSH 0.3.0-rc.2（`engines.dsh` 由 `>=0.2.x` 改为 `>=0.3.0-rc.2 <0.4.0-0`）

宿主侧判定规则：`engines.dsh` 存在时**单独决定**兼容性（peerDependencies 被忽略），
且范围匹配带 `includePrerelease`（`semver.satisfies(runtimeVersion, range, { includePrerelease: true })`），
故下界必须抄全后缀 `0.3.0-rc.2`——写成 `^0.3.0` 会把 rc.2 拒之门外。
上界 `0.4.0-0` 同时挡掉 0.4.0 的预发布。

- `engines.node` 全部对齐宿主的 `^24.22.3 || >=26.13.1`（宿主自 0.2.3-alpha.1 起要求该 Node，
  内含 undici 2026-11 安全修复）；此前各包散落着 `>=22` / `>=22.12` / `>=22.18`，
  `dsh-llm-fallback` 与 `dsh-open-design` 则完全没声明。
- 开发期依赖的 `@deepseek-ai/dsh-*` 钉到 `0.3.0-rc.2`（此前是 `^0.2.3-alpha.4` / `^0.2.2-rc.5` 漂移范围），
  `@deepseek-ai/cordis` 对齐 `^4.2.0`；`@deepseek-ai/dsh-tools` 等 peer 范围上界放宽到 `<0.4.0-0`。

**行为变更**（随宿主 0.3.0-rc.2 的预设与接口演进）：

- `dsh-kanban-mode` 的 standard 预设复刻跟到 0.3.0-rc.2：`tool-office` → **`tool-document`**
  （`@deepseek-ai/dsh-tool-office` 改名 `@deepseek-ai/dsh-tool-document`）、新增 **`tool-cordis`** 行、
  `tool-fs` 行不再带 `config.applyPatch: false`（上游已删该 config）。顶层 24 行 + 看板上下文 1 行 = 25 行。
- 跨平台读取修正（随 0.3.0-rc.2 宿主上的 Linux 实测暴露）：
  `dsh-vitepress` 知识库路径解析不再把 `/` 硬换成 `\`（POSIX 下 `guide/index.md`
  会被当成单个文件名，读取必然 ENOENT）；`dsh-open-design` 契约测试的
  配置目录改用系统临时目录（此前 Windows 风格字面路径会在 POSIX 上真的落一个
  同名字面目录，污染工作树）。

破坏性说明：0.x 包的 `minor` 即破坏性变更——新版本插件不再装入 0.2.x 宿主，
需要先把宿主升到 0.3.0-rc.2。
