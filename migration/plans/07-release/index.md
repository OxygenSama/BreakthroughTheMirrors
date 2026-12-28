# 发版体系

引入基于 tag 的 GitHub Action Release.

## 后续任务

- [ ] 搭建 action
- [ ] 构建基于 sem ver 的一键 tag 脚本
- [ ] 构建全部基于 GitHub Action 的安全发版工作流, 移除对开发者的设备依赖

配置文件见:

- [tag.cjs](../../assets/tag.cjs): 一键 tag 脚本

更新包 (`build:update`) 需发布者本机私钥签名, 不在 CI 中执行.
