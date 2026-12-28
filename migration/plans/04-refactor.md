# 全量整理

全量代码整理.

当前代码未使用 TypeScript, 未使用 ESM, 未进行基础的代码分层, 应分阶段, 分步骤的进行全量代码整理.

目标形式为:

- src 内全量 ts 文件
- `type: module` 的全量 ESM
- electron 推荐的 `src/main`, `src/renderer`, `src/preload` 三大主文件夹

## 后续任务

- [ ] 分阶段的完成迁移计划
- [ ] 按结构拆分模块, 并再按 feature 组织文件
- [ ] 分批全量迁移, 并直接移除过时 test
- [ ] lint 和 typecheck 通过
