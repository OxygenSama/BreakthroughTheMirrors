# 提交规范

引入 husky 的 git-hook.

git-hook 应执行 lint 检查, type 检查和 commit message 检查, 分别使用 eslint(antfu eslint), tsc -b 和 commitlint.

## 后续任务

- [ ] 当前 .gitignore 使用了全量排除和部分赦免的白名单模式, 与常见的直接排除完全相反, 后续应改回正常的直接排除模式.
