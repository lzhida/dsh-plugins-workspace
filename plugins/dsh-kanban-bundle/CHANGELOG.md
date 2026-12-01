# @zhidal/dsh-kanban-bundle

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
