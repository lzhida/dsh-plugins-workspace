---
'@zhidal/dsh-vitepress': minor
---

补 B：文档骨架与导航生成（多页模板 + sidebar/nav 推断）

- `vitepress_init` 从「一个首页」升级为**多页骨架**：`getting-started` / `guide`
  / `reference` / `api` / `faq` / `changelog` 六类分节按 `sections` 入参裁剪，
  幂等（已存在页面一律跳过，不覆盖用户手写内容）。
- 新增 `src/templates/` 纯函数层：`pages`（分节页与首页渲染）、`nav`（按目录
  推断 `nav` / `sidebar`，支持数字前缀排序、`frontmatter.title` 与目录分组）、
  `readme`（把 README 收编成首页，相对图片引用只告警不改写）、`yaml`（YAML
  标量与路径字面量转义，杜绝 frontmatter 注入）。
- 首页按钮落点由 `resolveHomeLinks(sections)` 统一计算：主按钮
  `getting-started` → `guide` → 首个已选分节，次按钮取 `reference`/`api`/`faq`/
  `changelog` 中第一个不同于主按钮者。**没有可用落点就不出按钮**——宁可少一个
  按钮，也不生成指向未生成页面的死链。
- 扫描有硬边界：跳过 `.vitepress` / `public` / `node_modules` / `dist` 与隐藏
  目录，符号链接一律不跟随（防越界），深度 ≤ 4、页数 ≤ 200。
- `ScaffoldFs.readDir` 由 `string[]` 改为 `ScaffoldDirEntry[]`（需要条目类型才能
  识别软链）。该接口是模板层内部契约，未从包入口导出，仓内唯一实现与唯一消费
  方都在本插件内，故按内部类型演进处理。
