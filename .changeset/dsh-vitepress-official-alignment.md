---
'@zhidal/dsh-vitepress': minor
---

扩 2：对齐 VitePress 官方能力（布局 / 国际化 / 主题骨架）

- `layout` 回到它该在的地方——**frontmatter 字段**，`config.mts` 顶层不再出现
  `layout`（那是页面级概念，写到配置里是无效配置）；首页 `home`、其余页 `doc`。
- `vitepress_init` 生成的主题骨架补齐 `themeConfig`：`nav` / `sidebar` /
  `socialLinks` / `search: { provider: 'local' }` / `lastUpdated` / `outline`，
  配置统一走官方 `defineConfig`。
- 国际化：`i18n.enabled` 时按语言生成 `locales` 映射，**每个子 locale 都落一份
  骨架与首页**（只声明 `/<键>/` 而不落文件，切语言就是 404），子 locale 首页
  按钮指向本语言页面。
- 会话引导（system-prompt 段）与面板文案同步说明布局、语言与主题开关。
- 模板以项目实装版本为准，不引入 alpha 特性。
