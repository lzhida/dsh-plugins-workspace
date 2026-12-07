---
'@zhidal/dsh-kanban': patch
---

客户端官方面板注册对齐 DSH 0.2.3-alpha.4 的槽位契约：槽位注册表改由 `ctx.slots`（渲染进程持有的 `SlotRegistry`）优先取用、`ctx.get('slots')` 作为回退，取值助手对「服务未就绪」时的属性访问与服务查找都做了异常兜底；四处注册（`main` / `sidebar.panellist` / `conversation.view` / `plugins.row.config`）统一收敛到 `registerSlot` 助手，并**保留 `inject` 包 `register` 的等待语义**——alpha.4 与 0.2.2-rc.5 的注册表都提供 `inject`，宿主自己的插件管理器也正是这样注册，而 `register` 对未声明的槽位会抛 `slot "<name>" is not declared`（本插件的四个槽位全部由别的包声明，其中 `plugins.row.config` 是插件管理器 `main` 条目 `children` 表里的子槽位）。新增 `src/client/official-panel-host-contract.test.tsx` 契约单测：假注册表复刻宿主「未声明即抛错」与「`inject` 等声明后执行」两条规则，钉住四个槽位键与选项形状、label 函数形态、`conversation.view` 的会话 id 注入参数，以及 `ctx.slots` 优先 / `ctx.get` 回退的取值顺序。

运行时行为不变：注册时机仍由宿主槽位声明驱动，注册项内容与释放时机均未改动。
