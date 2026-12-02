---
'@zhidal/dsh-kanban': minor
'@zhidal/dsh-kanban-bundle': minor
---

移除 URL 凭据通道：事件流改用 `fetch` + `ReadableStream` 自行解析 SSE 帧（原生 `EventSource` 无法自定义请求头），所有请求统一带 `x-dsh-kanban-key` 请求头，URL 里不再出现任何凭据；删除 0.3.0 引入的短时效票据全链路（票据存储 / 签发端点 / 客户端换票），并给宿主首页注入 `<meta name="referrer" content="no-referrer">` 防止手动跳转外带地址。宿主与客户端必须同版本发布：0.2.x 的 `?key=` / 0.3.x 的 `?ticket=` 查询参数宿主均不再识别。
