---
'@zhidal/dsh-kanban': minor
'@zhidal/dsh-kanban-bundle': minor
---

看板路由密钥不再进 URL：新增短时效只读票据，EventSource 改带 `?ticket=`，附件图片改走 fetch + blob

- 宿主：新增内存票据存储（64 位随机、默认 1 小时 TTL、只允许 GET/HEAD）与 `POST /dsh-kanban/ticket` 签发端点（需主密钥 + application/json）
- 客户端：用请求头换票据并缓存，SSE 断流自动续期重连（上限 3 次），附件图片改 fetch + blob
- 主密钥（`x-dsh-kanban-key` 头或 `?key=`）仍是全权限凭据，`?key=` 向后兼容
- 宿主与客户端必须同版本发布
