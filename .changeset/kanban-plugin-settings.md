---
'@zhidal/dsh-kanban': minor
'@zhidal/dsh-kanban-bundle': minor
---

看板设置迁移到插件详情页：插件在宿主「插件管理」的看板基座行注册 `plugins.row.config` 槽位（key 按「组合包 npm 名 `#` 行 id」规则，bundle 安装与单独安装两种形态各注册一次），行详情页出现完整设置表单（含外部会话同步面板）；侧栏面板不再保留设置入口与设置模态。设置的数据源与存储模型不变（仍走插件自己的 `GET/POST /dsh-kanban/settings(/update)`），未使用宿主 `ConfigPageForm` 通道，与官方 `dsh-mnemon` 的做法一致。保存成功后表单自动回到干净状态；分支前缀按宿主规则归一化后比对。注意：「配置」控件只在该行处于启用状态时出现。
