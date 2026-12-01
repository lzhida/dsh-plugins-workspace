# @zhidal/dsh-kanban-bundle

## 0.1.2

### Patch Changes

- 修复 0.1.1 发布产物：其依赖字段被以未解析的 workspace:* 字面量写进 registry（npm 暂存发布不识别 pnpm workspace 协议，安装即失败）。0.1.2 经修复后的流水线发布，依赖解析为确切版本（dsh-kanban@0.1.1 + dsh-kanban-mode@0.1.0）；包内容与 0.1.1 一致（repository 元数据修复版）。建议勿安装 0.1.1。

## 0.1.1

### Patch Changes

- 移除旧版改名迁移层，新增专属目录归位搬迁层：默认数据与配置目录改为 ~/.dsh/plugins/dsh-kanban/，首启把本插件自有文件搬入该目录（防覆盖、失败只告警、重复启动幂等）；旧版 dsh-taskboard* 文件永不被读取、改名或改写，用户自定义数据目录优先且内容不被触碰。
- Updated dependencies
  - @zhidal/dsh-kanban@0.1.1
