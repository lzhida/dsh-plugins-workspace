---
'@zhidal/dsh-kanban': minor
'@zhidal/dsh-kanban-bundle': minor
---

为看板插件的 HTTP 路由加入实例级密钥校验（凭据校验系列 1/3 + 2/3）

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
