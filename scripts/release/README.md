# 子包版本管理与发布(Changesets + tag 助手)

子包版本管理采用 **[Changesets](https://github.com/changesets/changesets)**
作为版本递增与 CHANGELOG 引擎(`.changeset/` 目录,`@changesets/cli` devDependency);
`scripts/` 下只保留一个轻量 **tag 助手**,补足 Changesets 不支持的
`{短包名}-v{X.Y.Z}` git tag 语义。纯 TypeScript,由 `jiti` 直跑,无构建步骤。

## 选型结论(2026-10-12,按用户要求切换)

| 候选方案                                                   | 结论 | 原因                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Changesets(现行)**                                       | ✅   | JS monorepo 事实标准:changeset 文件声明变更 → `version` 统一写回版本与 CHANGELOG → `publish` 发布 npm;私有包可配 `privatePackages.version: true` 一并参与版本管理;对之前不满足的 tag 格式缺口,以薄 tag 助手补足                                                                              |
| 自研 release CLI(上一版)                                   | ❌   | 已按用户要求废弃:bump/提交/CHANGELOG 均为重复造轮子,缺少变更声明工作流与变更日志产出;仅 tag 助手部分保留沿用                                                                                                                                                                                 |
| Tauri 官方插件 monorepo 同款(`.changes/` + `changes` 工具) | 借鉴 | [plugins-workspace v2](https://github.com/tauri-apps/plugins-workspace) 的 git tag 实际形态为 `updater-v2.13.3`、`shell-js-v2.5.0`,即 `{pkg}-v{X.Y.Z}`——与本仓库 tag 约定完全一致,本仓库沿用该 tag 约定;但其 `changes` 工具面向 Rust+JS 混合仓库、生态较小,JS 仓库仍以 Changesets 为标准选择 |
| pnpm 原生(`pnpm -r exec npm version` 等)                   | ❌   | 无集中版本/CHANGELOG/tag 语义,多包联动易错                                                                                                                                                                                                                                                   |

## 用法

```sh
# —— 版本管理(Changesets)——
pnpm changeset              # 声明一次变更:选包、选 semver 档位、写摘要
pnpm changeset:version      # 消费 changeset 文件:写回版本号 + 生成各包 CHANGELOG.md
pnpm changeset:publish      # 手动发布公开包到 npm(自动流水线的备用路径)

# —— tag 发布(本工具,tag 名 = {短包名}-v{X.Y.Z};message 自动带 CHANGELOG 版本段)——
pnpm release list                       # 子包清单:包名 / 版本 / 可见性 / tag 名预览
pnpm release tag dsh-kanban          # 为当前已提交版本补打 annotated tag
pnpm release tag --all                  # 批量:尚无 tag 的子包全打,已有的跳过(幂等)
pnpm release tag --all --dry-run        # 预览将创建/跳过哪些 tag 与 tag message,零副作用

# —— npm 发布流水线(tag 推送触发,CI 自动;本地可 dry-run)——
pnpm release publish dsh-llm-fallback-v0.3.2           # 按tag决策并发布(公开包正式版)
pnpm release publish dsh-llm-fallback-v0.3.2 --dry-run # 只预览三态决策,不发npm
pnpm release github-release dsh-llm-fallback-v0.5.0    # 创建 GitHub Release(notes = CHANGELOG 版本段)
pnpm release github-release dsh-llm-fallback-v0.5.0 --dry-run  # 预览命令与 notes
```

推荐发布流(与 `.changeset/README.md` 一致;发布线守护要求 tag 可从 main 到达):

```sh
pnpm changeset            # 1. 声明变更
pnpm changeset:version    # 2. 版本 + CHANGELOG 落盘
git add . && git commit   # 3. 人工审阅后提交,合入 dev(建议: chore(release): 发布新版本)
git switch main && git merge dev
                          # 4. 把集线合入发布线(main)——发布线守护的前提
pnpm release tag --all    # 5. 在 main 上批量打 {短名}-v{X.Y.Z} annotated tag
                          #    (message 自动带各包 CHANGELOG 版本段)
git push --follow-tags    # 6. push 永远由你手动执行,工具绝不自动 push
                          # 7. 公开包正式版 tag 推送后,Release 流水线自动发到
                          #    npm 暂存队列,并创建 GitHub Release(notes = 各包
                          #    CHANGELOG 版本段);去 npmjs.com 包页(或 `npm
                          #    stage approve`,2FA)人工放行,版本才公开可安装
```

## 发布流水线(tag 推送 → npm 暂存 → 人工放行)

`.github/workflows/release.yml` 监听 `push: tags: ['*-v*']`,检出 tag 指向的
commit,先跑与 CI 完全相同的门禁链(format:check → lint → typecheck → test),
再执行 `pnpm release publish "${{ github.ref_name }}" --client npm-stage`,
与本地 CLI 共用 `scripts/release/publish.ts` 的同一套决策逻辑;npm 暂存成功
后执行 `pnpm release github-release "${{ github.ref_name }}"` 创建 GitHub
Release(notes = 包 CHANGELOG 版本段,见下):

| tag 形态                                        | 决策      | 行为                                                                                                                                                          |
| ----------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{短名}-v{正式版}`,短名命中唯一**公开**包       | `publish` | CI 执行 `npm stage publish --access public`(OIDC 暂存)+ 创建 GitHub Release(notes = CHANGELOG 版本段);本地默认 `pnpm publish --no-git-checks --access public` |
| 同上,但该版本**已存在于 npm registry**          | `publish` | 幂等跳过 npm 发布(退出 0,不打 npm),流水线**继续**创建 GitHub Release;结果标 `skipped: 'already-published'`(见「registry 幂等守卫」)                           |
| `{短名}-v{预发布版}`(如 `-rc.1`)                | `skip`    | 按约定不发 npm、不建 GitHub Release,退出 0 并留日志                                                                                                           |
| `{短名}-v{正式版}` 但包为 `private: true`       | `skip`    | 私有包不发 npm、不建 GitHub Release,退出 0 并留日志                                                                                                           |
| 不符合 `{短名}-v{semver}` 约定的 tag            | `skip`    | 与流水线无关,退出 0                                                                                                                                           |
| 短名无对应包 / 短名命中多个 scope 包            | `fail`    | `PKG_NOT_FOUND` / `PKG_AMBIGUOUS`,非零退出                                                                                                                    |
| tag 版本 ≠ tag 指向 commit 上 package.json 版本 | `fail`    | `TAG_VERSION_MISMATCH`,非零退出                                                                                                                               |
| tag 指向的提交不可从发布线 main 到达            | `fail`    | `TAG_NOT_ON_MAIN`,非零退出(发布线守护,见下)                                                                                                                   |
| tag 在仓库中不存在(版本恰好与清单一致)          | `fail`    | `TAG_NOT_FOUND`,非零退出                                                                                                                                      |

前置与边界:

- **凭证(现行:npm OIDC trusted publishing + 暂存发布,免 token)**:CI 用
  GitHub 的短时 OIDC id-token 向 npm 换取一次性凭证,仓库无需任何 npm secret。
  发布模式为 npm 推荐的**暂存发布**:工作流执行 `npm stage publish` 把版本送进
  暂存队列(后台可见、不可安装),维护者去 npmjs.com 包页 Staged versions 审阅
  放行,或本地 `npm stage approve <stage-id>`(2FA)后才公开。暂存命令在
  trusted publishing 下始终允许,**无需勾选 Allow npm publish**(即 npm 提示
  "Not recommended" 的那个直发勾选,保持不勾即可)。前置是一次性人工登记
  (2026-10-13 起):npmjs.com → `@zhidal/dsh-llm-fallback` 包页 → Settings →
  Trusted Publisher,登记 `lzhida/dsh-plugins-workspace` + workflow
  `release.yml`。npm 自动生成 provenance attestation,无需 `--provenance`;
  注意 provenance 校验要求包 manifest 的 `repository.url` 与发布仓库一致
  (2026-12-01 dsh-kanban-bundle@0.1.1 因缺 repository 字段被 E422 拒)。
  CI 固定 `--client npm-stage`(npm ≥ 11.5.1,Node 24 内置版满足),因 pnpm 11
  原生 publish 的 OIDC 在 CI 尚不可靠(见 pnpm/pnpm#11513)且 pnpm 无 stage
  子命令。
- **workspace 协议依赖的暂存绕行(2026-12-01 起)**:npm 不认识 pnpm 的
  `workspace:` 依赖协议,`npm stage publish` 会把 `workspace:*` 字面量原样
  写进 registry manifest(同日 dsh-kanban-bundle@0.1.1 坏包实测,消费端安装
  即失败)。publishForTag 在 npm-stage 客户端检测到包的
  dependencies/peerDependencies/optionalDependencies 含 `workspace:` 前缀时
  (devDependencies 不检测,不进消费端安装树),改为两步:`pnpm pack
--pack-destination <临时目录>`(pnpm 解析协议为确切版本,并触发 prepack
  构建)→ 对目录内唯一 `*.tgz` 执行 `npm stage publish <tarball>`。pack 未
  产出 tarball 抛 `PACK_OUTPUT_MISSING`;Windows 本机执行时含空白路径参数按
  cmd 语义加引号防 shell 分词(Node DEP0190)。本地 `pnpm publish` 无此问题
  (pnpm 原生解析 workspace 协议),绕行仅作用于 npm-stage 客户端。
- **凭证(备选:granular token)**:若临时退回 token 方案,`NPM_TOKEN` 必须是
  **Granular Access Token** 且创建时勾选 **Bypass 2FA**(npm 自 2025-12-09 起
  永久吊销经典 token;所有包默认强制 2FA,未勾 Bypass 2FA 的 token 发布时会被
  要求 OTP,CI 中直接失败),并把 workflow 发布步骤改回 `pnpm publish` 路径。
- **本地发布**:本地手动 `pnpm publish` 被 2FA 拦下属预期安全行为——按提示输
  OTP,或 `PNPM_CONFIG_OTP=<码>` 免交互;本地 `--client npm-stage` 同样只进
  暂存队列,放行动作永远在人工手里。
- **发布线守护(main 可达性,2026-10-13 起)**:publish 决策要求 tag 存在且其
  指向的提交可从发布线 main 到达(相等或为其祖先;发布线 ref 本地 `main`
  优先,回退 `origin/main`——CI 按 tag 检出是 detached HEAD,`release.yml`
  以 `fetch-depth: 0` 拉全量历史保证 ref 齐全)。从 dev 等集线提交直接打的
  tag 推送后 CI 以 `TAG_NOT_ON_MAIN` 失败,发布一律走「dev 合入 main →
  在 main 上打 tag」;dry-run 同样校验,预览与真实发布结果一致。
- **发布内容即 tag 内容**:非 dry-run 的 publish 前强制工作树干净
  (`pnpm publish` 打包的是工作树而非 tag 指向的提交,脏树会造成脱节);
  CI 全新检出天然干净,本地执行加 `--allow-dirty` 可显式越过。
- **构建**:发布触发各包自带 `prepack`(如 dsh-llm-fallback 自动 esbuild 出
  dist),流水线无需额外构建步骤。
- **registry 幂等守卫(2026-11-11 起)**:publish 决策落地前先用
  `npm view <包名>@<版本> version --json` 探测该版本是否已存在于 registry——已存在
  则跳过重复发布(结果标 `alreadyPublished` / `skipped: 'already-published'`,
  退出 0),让同一条流水线继续走后续步骤(CI 里的 GitHub Release 创建),而不是
  让 npm 以 EPUBLISHCONFLICT 把整条流水线拖红。动机:新包首发无法走 CI 的 OIDC
  (必须先有包才能在包页登记 Trusted Publisher,循环依赖),只能本地手工发布;
  首发后再推 tag 就会撞上重复发布。探测失败按 fail-open(视为未发布,交由 npm
  裁决),不因一次网络抖动卡死发布;探测器自身抛异常同样按 fail-open(视为未发布,
  交由 npm 裁决);dry-run 全程不触网(版本探测一并跳过)——因此
  **`--dry-run` 预览不会体现「该版本已存在、会跳过」**(预览只给命令,不查 registry);
  版本已存在时不再要求工作树干净(本次本就不发布)。**边界**:守卫只看**已公开**
  到 registry 的版本——若首发走的是 npm 暂存队列(本地 `--client npm-stage`)
  且尚未放行,版本只在暂存队列、不在公开 packument,守卫探测不到(需鉴权才能
  查暂存态,CI 的 OIDC 凭证仅在发布时铸造),此时仍会重复暂存并由 registry 侧
  拒绝——请首发后先在 npm 后台放行,再推 tag。
- **GitHub Release(tag 内容的"给人看"形态,2026-10-14 起)**:npm 暂存
  成功后,工作流执行 `pnpm release github-release <tag>` 自动创建 GitHub
  Release——title 为 `{包名} v{版本}`,notes 取包 CHANGELOG.md 中该版本的
  段落,与 annotated tag message 同源(见下节),三处内容一致。Release 在
  暂存时创建而非 npm 放行后:放行是 npm 后台的人工动作、无 CI 触发点,tag
  内容即发布内容。prerelease / 私有包 / 非发布 tag 按发布决策跳过不创建;
  release 已存在(流水线重放)幂等跳过。本地补建:`pnpm release
github-release <tag>`(需 gh 已安装并登录,或配置 GH_TOKEN)。创建步骤
  需要的权限为 `contents: write`(workflow 已授予),凭证用内置
  GITHUB_TOKEN。
- **不变式**:工具与流水线都不 push、不做 dist-tag
  管理(Trusted Publisher 的 Allow npm dist-tag 保持关闭);prerelease 想发
  npm 时仍走手动 `pnpm changeset:publish` / `pnpm publish`(带 dist-tag 自理)。

## 语义与边界

- **tag 命名**:短包名(不含 npm scope,与包目录同名)+ `-v` + 精确版本
  (如 `dsh-kanban-v0.2.0`),与 Tauri 官方插件 monorepo 的 tag 形态一致,
  同仓库多插件的发布标记互不干扰。Changesets 原生 tag 硬编码为
  `pkg@version`(`changeset publish` / `changeset git-tag` 均不可配置格式),
  故配置 `privatePackages.tag: false` 全部关掉,tag 语义由本工具统一。
- **tag message(2026-10-14 起)**:annotated tag 的 message 为
  `{包名} v{版本}` + 空行 + 包 CHANGELOG.md 中该版本的段落(提取逻辑见
  `changelog.ts`,容错 `## [v?]x.y.z` 与尾部日期注释)——`git show <tag>`
  与 GitHub tag 页可直接读更新内容,与 GitHub Release notes 同源。段落
  缺失(无 CHANGELOG / 无该版本)降级为纯 subject,打 tag 永不因此失败。
- **tag 前提**:tag 指向 HEAD,因此当前版本号必须已提交;脏工作树默认拒绝
  (避免 tag 名与提交内容脱节),`--allow-dirty` 是显式逃生门。
- **幂等批量**:`tag --all` 对已有同名 tag 的包跳过而非报错,可安全重复执行;
  单包 `tag <包名>` 遇已存在 tag 则显式 `TAG_EXISTS` 报错。
- **版本合法性**:打 tag 前校验清单版本为合法 semver(`INVALID_CURRENT_VERSION`),
  防止把垃圾版本打进 tag;版本递增/降级防护由 Changesets 负责。
- **workspace 模式**:只支持 `pnpm-workspace.yaml` 中字面目录与单层通配
  (`plugins/*`);复杂 glob 显式报错,不静默漏包。
- **私有包**:`private: true` 的包经 `privatePackages.version: true` 同样参与
  版本递增与 CHANGELOG;tag 是仓库内的发布标记,与 npm publish 解耦,
  仅 `@zhidal/dsh-llm-fallback` 走 npm 公开发行。
- **永不自动 push**:`git push --follow-tags` 由人执行。

## 结构

```
.changeset/
  config.json          Changesets 配置(baseBranch=dev、privatePackages.version=true/tag=false)
  README.md            Changesets 工作流说明
scripts/
  pkg-release.ts       CLI 入口(list / tag <包名|--all> / publish <tag> / github-release <tag>,参数解析、输出、退出码)
  release/
    core.ts            纯函数:semver 解析校验、tag 名生成、包名解析、ReleaseError(16 种错误码)
    workspace.ts       workspace 模式解析、子包发现(只读)
    git.ts             git 子进程薄封装(结构化错误)+ 发布线解析与可达性判定
    changelog.ts       包 CHANGELOG 版本段提取(纯函数)+ tag message / release notes 组装
    workflow.ts        tagPackage / tagAllPackages 编排(dry-run、脏树与 tag 冲突检查、CHANGELOG tag message)
    publish.ts         发布流水线:parseReleaseTag / isStableVersion / decidePublish / parseVersionProbeResult 纯函数 + 发布编排(pnpm/npm 双客户端,发布线 main 可达性守护,registry 版本探测幂等守卫)
    github-release.ts  GitHub Release 创建:复用 decidePublish,notes 取包 CHANGELOG 版本段(gh 执行器注入,幂等)
    *.test.ts          单测 + 临时 git 仓库端到端回归
.github/workflows/
  ci.yml               push/PR 门禁(镜像本地提交前检查链)
  release.yml          tag 推送 → npm 发布流水线(门禁 + release publish 决策 + GitHub Release 创建,OIDC 免 token)
```

错误以 `ReleaseError { code }` 结构化抛出:`PKG_NOT_FOUND`、`PKG_AMBIGUOUS`、
`INVALID_CURRENT_VERSION`、`TAG_EXISTS`、`TAG_NOT_FOUND`、`TAG_NOT_ON_MAIN`、
`RELEASE_LINE_NOT_FOUND`、`TAG_VERSION_MISMATCH`、
`DIRTY_WORKTREE`、`NOT_A_GIT_REPO`、`GIT_FAILURE`、`WORKSPACE_CONFIG`、
`PKG_VERSION_MISSING`、`PKG_MANIFEST_INVALID`、`PUBLISH_FAILED`、
`USAGE`;CLI 以非零码退出并打印 `[CODE] 文案`。
