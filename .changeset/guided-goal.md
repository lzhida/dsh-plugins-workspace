---
'@zhidal/dsh-guided-goal': minor
---

新增私有插件行 `dsh-guided-goal`（`@zhidal/dsh-guided-goal`）：注册 `/guided-goal` 斜杠命令，用一次结构化访谈（成功标准 / 验证方式 / 轮数上限 / 范围边界 / 停止条件）把模糊需求逼成 5 段固定格式的可验证目标契约，再交给 dsh 内置 goal 子系统（`goals.create`）执行；自动续跑、轮数预算、状态展示全部复用 `dsh-goal` 与 `goal-round-driver`，插件不自建续跑循环、不写 goal 事件、不存本地文件。

**行为**：带一句话目标时跑 5 题（参数即 `## Objective`），无参数时 6 题（首题问目标）；粘贴已含 5 段标题（`## Objective` / `## Success criteria` / `## Verification` / `## Boundaries` / `## Stop conditions`）且 Objective 非空的契约时跳过访谈。逐题单独 `userQuestions.ask`，可取消且取消不创建目标；多选题支持选项 + 自填，自定义列表按换行/分号拆条。轮数写入 `Stop conditions` 末条 bullet（`轮数上限：N 轮（maxGoalRounds=N）`），默认 8、夹紧 1000；`parseMaxGoalRounds` 读 `maxGoalRounds=N` 或「最多 N 轮」，渲染-解析往返幂等。缺 `Success criteria` / `Verification` 仍创建但摘要提示契约不完整；已有 `active`/`paused`/`blocked` 目标时在访谈前返回与 `/goal` 逐字一致的错误；`goals` / `userQuestions` 缺失、`ASK_ABORTED`、`NO_PROVIDER`、`GOAL_ALREADY_EXISTS` 均有可读文案。

**边界**：v1 不注入 system prompt、不注册模型可调用的提交工具（目标创建只发生在宿主侧命令 handler，由人类命令授权）、不支持附件输入。包为 TS 源码入口（`main: src/index.ts`），仅支持 `link:` 安装；`inject = ['commands']`，`goals` 与 `userQuestions` 在 handler 内软取。私有包不发布 npm。设计见 `plugins/dsh-guided-goal/docs/design.md`。
