# @zhidal/dsh-kanban-bundle

## 0.1.1

### Patch Changes

- 移除旧版改名迁移层，新增专属目录归位搬迁层：默认数据与配置目录改为 ~/.dsh/plugins/dsh-kanban/，首启把本插件自有文件搬入该目录（防覆盖、失败只告警、重复启动幂等）；旧版 dsh-taskboard* 文件永不被读取、改名或改写，用户自定义数据目录优先且内容不被触碰。
- Updated dependencies
  - @zhidal/dsh-kanban@0.1.1
