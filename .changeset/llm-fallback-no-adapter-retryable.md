---
'@zhidal/dsh-llm-fallback': patch
---

0.7.0：`NO_ADAPTER` 纳入默认可重试码——失效 provider 成员照常切下一成员。

- **动机**：宿主 dsh-llm 对未注册 provider 在请求构建期抛 `NO_ADAPTER`（`no adapter registered for provider "X"`）。组内成员指向已删除/改名的 provider、或指向运行期被删除的组名（配置期自嵌套校验只挡装载，拦不住运行期变更）时，此前该失败不在白名单、组不切换，整组在失效成员上中断。
- **语义**：与 0.6.0 纳入的 `UNKNOWN_MODEL` 完全同构的确定性成员失效——同 provider 重试必然复现，切到下一成员是唯一有意义的恢复路径；失效成员照常进冷却并留痕（切换日志 / recent / 冷却面板），客户端失效标记 + 显式保存剔除兜底不变。
- **边界不变**：`INVALID_REQUEST`（覆盖真 400 参数错误，太宽泛）与 `PI_AI_ERROR`（pi-ai 异质兜底码：pending / deferred / 未分类网关错误混在一起）仍不纳入，防过切。
- 已自定义 `retryableCodes` 的用户不受默认值变更影响，无需迁移。
