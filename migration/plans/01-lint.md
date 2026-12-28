# 代码检查与格式化

引入 antfu eslint 相关配置, 使用 antfu eslint 自带的 stylistic 和 prettier 进行 lint 和 format.

相关配置已实现, 全量 reformat 已完成, 相关命令已加入 package.json.

## 后续任务

- [ ] 由于项目质量问题, 迁移成本过高, 当前 antfu eslint 配置里写入了大量覆写 / 关闭规则. 后续迁移阶段应逐步修复并移除这些覆写规则, 使项目尽可能满足 antfu 标准.
