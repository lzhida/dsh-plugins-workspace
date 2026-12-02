# @zhidal/dsh-kanban-bundle

## 0.4.0

### Minor Changes

- 34c5325: 移除 URL 凭据通道：事件流改用 `fetch` + `ReadableStream` 自行解析 SSE 帧（原生 `EventSource` 无法自定义请求头），所有请求统一带 `x-dsh-kanban-key` 请求头，URL 里不再出现任何凭据；删除 0.3.0 引入的短时效票据全链路（票据存储 / 签发端点 / 客户端换票），并给宿主首页注入 `<meta name="referrer" content="no-referrer">` 防止手动跳转外带地址。宿主与客户端必须同版本发布：0.2.x 的 `?key=` / 0.3.x 的 `?ticket=` 查询参数宿主均不再识别。
- 5be7c9f: 看板设置迁移到插件详情页：插件在宿主「插件管理」的看板基座行注册 `plugins.row.config` 槽位（key 按「组合包 npm 名 `#` 行 id」规则，bundle 安装与单独安装两种形态各注册一次），行详情页出现完整设置表单（含外部会话同步面板）；侧栏面板不再保留设置入口与设置模态。设置的数据源与存储模型不变（仍走插件自己的 `GET/POST /dsh-kanban/settings(/update)`），未使用宿主 `ConfigPageForm` 通道，与官方 `dsh-mnemon` 的做法一致。保存成功后表单自动回到干净状态；分支前缀按宿主规则归一化后比对。注意：「配置」控件只在该行处于启用状态时出现。
- b6dfc96: 会话视图新增「任务看板」页签：只显示当前会话所属工作区的任务，作用域固定（不提供跨工作区切换，也不改侧栏面板的筛选状态）。会话到工作区的归属由宿主侧新增只读路由 `GET /dsh-kanban/session-workspace` 反查（会话快照本身不带工作区字段），客户端只请求一次并在本地按工作区过滤；未绑定工作区的会话显示提示文案而非错误。

  与本次同批发布的 0.4.0 还包含事件流 header-only 化（凭据不再进 URL），**宿主与客户端必须同版本发布**。

### Patch Changes

- Updated dependencies [34c5325]
- Updated dependencies [5be7c9f]
- Updated dependencies [b6dfc96]
  - @zhidal/dsh-kanban@0.4.0

## 0.3.0

### Minor Changes

- d1512a2: 看板路由密钥不再进 URL：新增短时效只读票据，EventSource 改带 `?ticket=`，附件图片改走 fetch + blob

  - 宿主：新增内存票据存储（64 位随机、默认 1 小时 TTL、只允许 GET/HEAD）与 `POST /dsh-kanban/ticket` 签发端点（需主密钥 + application/json）
  - 客户端：用请求头换票据并缓存，SSE 断流自动续期重连（上限 3 次），附件图片改 fetch + blob
  - 主密钥（`x-dsh-kanban-key` 头或 `?key=`）仍是全权限凭据，`?key=` 向后兼容
  - 宿主与客户端必须同版本发布

### Patch Changes

- Updated dependencies [d1512a2]
  - @zhidal/dsh-kanban@0.3.0

## 0.2.0

### Minor Changes

- 25677d1: 为看板插件的 HTTP 路由加入实例级密钥校验（凭据校验系列 1/3 + 2/3）

  宿主侧：实例启动时生成一枚一次性 64 位十六进制密钥，经 `ctx.webServer.tapIndex`
  注入到宿主 index 的 `<meta name="dsh-kanban-key">`；`/dsh-kanban/*` 路由（REST、
  SSE、附件）统一校验请求头 `x-dsh-kanban-key` 或 `?key=`，缺失或不匹配一律返回
  401 `unauthorized`，OPTIONS 预检直接 204。插件的 `kanban_*` 工具链路不受影响。

  客户端侧：所有 fetch 走统一封装注入密钥头，SSE 与附件图片走 `?key=`（EventSource
  与 `<img>` 无法带请求头）；页面无 meta（未经过密钥宿主）时不发请求并显示「凭据已
  失效，请刷新页面」横幅，SSE 被拒后停止重连避免冲击网关；跨源 URL（绝对地址、
  `data:`、协议相对地址）一律不追加密钥。

  ⚠️ 宿主与客户端必须同版本发布：只升级其中一侧会导致看板全量 401（界面给出刷新
  提示，不会白屏）。

### Patch Changes

- Updated dependencies [25677d1]
  - @zhidal/dsh-kanban@0.2.0

## 0.1.2

### Patch Changes

- 修复 0.1.1 发布产物：其依赖字段被以未解析的 workspace:* 字面量写进 registry（npm 暂存发布不识别 pnpm workspace 协议，安装即失败）。0.1.2 经修复后的流水线发布，依赖解析为确切版本（dsh-kanban@0.1.1 + dsh-kanban-mode@0.1.0）；包内容与 0.1.1 一致（repository 元数据修复版）。建议勿安装 0.1.1。

## 0.1.1

### Patch Changes

- 移除旧版改名迁移层，新增专属目录归位搬迁层：默认数据与配置目录改为 ~/.dsh/plugins/dsh-kanban/，首启把本插件自有文件搬入该目录（防覆盖、失败只告警、重复启动幂等）；旧版 dsh-taskboard* 文件永不被读取、改名或改写，用户自定义数据目录优先且内容不被触碰。
- Updated dependencies
  - @zhidal/dsh-kanban@0.1.1
