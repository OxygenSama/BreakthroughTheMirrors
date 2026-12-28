# migration

当前项目工程化程度几乎为 0, 因此进行如下工程化迁移, 请持续推进该任务以构建高质量, 可维护的开源项目.

## 结构

- `plans/`: 各阶段迁移方案
- `assets/`: 方案所需的资源文件

## 计划索引

- [ ] 代码检查与格式化([01-lint](./plans/01-lint/index.md)): 引入 antfu eslint
- [ ] 提交规范([02-git-hook](./plans/02-git-hook/index.md)): 引入 husky 和 commit lint
- [ ] 持续集成([03-ci](./plans/03-ci/index.md)): 引入 GitHub Action CI
- [ ] 全量整理([04-refactor](./plans/04-refactor/index.md)): 全量代码整理
- [ ] 渲染层迁移([05-renderer](./plans/05-renderer/index.md)): 引入 vite react
- [ ] 测试迁移([06-test](./plans/06-test/index.md)): 移除无用和低质量测试, 引入 vitest
- [ ] 发版体系([07-release](./plans/07-release/index.md)): 引入基于 tag 的 GitHub Action Release
