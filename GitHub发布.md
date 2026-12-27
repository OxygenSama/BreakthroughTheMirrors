# GitHub 上传与发布步骤

日常开发使用 [私有仓库的 main 分支](https://github.com/OxygenSama/BreakthroughTheMirrors/tree/main)。向 main 推送源码后，客户端仍会沿用当前版本。只有在 GitHub 发布了更高版本的正式 Release，客户端才会提示更新。

## 第一次在另一台电脑上取源码

本机已经有仓库的情况下，请直接进入下面的日常流程。换电脑时，先给有权访问私库的 GitHub 账号配置 [SSH 密钥](https://docs.github.com/en/authentication/connecting-to-github-with-ssh)，再从一个新目录执行以下命令。首次连接时请对照 [GitHub 公布的主机指纹](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints)。

```powershell
git clone --branch main git@github.com:OxygenSama/BreakthroughTheMirrors.git desktop-client
Set-Location -LiteralPath .\desktop-client
npm.cmd ci
npm.cmd run prepare:vault
```

在 GitHub 的 [邮件设置](https://github.com/settings/emails) 查看账号专属的 `noreply` 地址。用 `git config --local user.name` 和 `git config --local user.email` 检查当前仓库的提交署名，必要时在命令末尾加上所需值进行设置。请使用公开昵称和账号专属的 [GitHub 隐私邮箱](https://docs.github.com/en/account-and-profile/reference/email-addresses-reference)。提交记录也包含姓名和邮箱。

## 日常上传

以下命令在 `desktop-client` 中执行。示例以修正界面并从 0.2.228 升到 0.2.229 为例。

### 1. 核对仓库并同步

```powershell
git status -sb
git remote get-url origin
git pull --ff-only origin main
```

应当位于 main，远端应当指向本项目。请在工作区干净时拉取。出现分叉或未保存的修改时，先检查差异并保留自己的工作，避免强推或覆盖本地文件。

### 2. 完成修改和版本登记

要发布补丁版本时，先在工作区干净时执行以下命令，然后修改相关源码。

```powershell
npm.cmd version patch --no-git-tag-version
```

这会更新 `package.json` 和 `package-lock.json`，不会生成提交或标签。把 `public/index.html` 中 `id="about-version"` 对应的数字同步为新版本，并在「更新历史」补充用户能看到的变化。仅维护文档时可以保留现有版本。

### 3. 本机验证

锁文件有变化时，请先退出客户端并执行 `npm.cmd ci` 重装依赖，再按下列顺序检查。

```powershell
npm.cmd audit
npm.cmd test
npm.cmd start
```

第一条联网核对 npm 依赖安全公告。若查询失败，请恢复连接后再查。发现风险时，先核对影响范围和修复版本，再做针对性升级。测试结束后确认失败数为零，打开应用查看「设置 → 关于破镜」的版本并检查本次改动。

### 4. 只暂存需要上传的文件

```powershell
git status --short
git add -- public/app.js public/index.html package.json package-lock.json
git diff --cached --stat
git diff --cached --check
npm.cmd run check:release
git diff --cached
```

把示例里的路径换成实际改过的源码、测试和说明。`check:release` 扫描 Git 暂存区里的所有文件，检查路径、凭据特征、版本、依赖来源、图标及字体指纹。随后在本机逐项阅读差异，特别检查姓名、学号、课程、会话、密钥、截图和本机路径。

如果误加了文件，用 `git restore --staged -- 文件名` 取消暂存，原文件会保留。修正后重新暂存并复查。不要上传外层工作区、历史存档、用户数据目录或整个开发环境。若凭据已泄漏，请立即撤销并更换，普通的新提交无法抹去历史记录。

### 5. 提交并推送

```powershell
git commit -m "修正界面布局并更新到 0.2.229"
git log -1 --format="%h %an <%ae> %s"
git push -u origin main
```

先看本次提交的署名和说明，确认没有私人邮箱后再推送。`-u` 会关联上游，后续可以使用 `git push origin main`。推送被拒绝时先核对远端变化，保留双方修改。

### 6. 核验上传结果

```powershell
git rev-parse HEAD
git ls-remote origin refs/heads/main
git status -sb
```

前两条输出的提交哈希应相同。浏览器打开 [main](https://github.com/OxygenSama/BreakthroughTheMirrors/tree/main)，确认仓库显示 Private，文件和提交说明符合预期。

## 准备好分发文件后再发布

1. 打开 [新建 Release](https://github.com/OxygenSama/BreakthroughTheMirrors/releases/new)，选定上一步已验证的提交。若目标是 main，请先确认分支顶端仍然是这个提交。
2. 创建与软件版本对应的标签，例如 `v0.2.229`。填写版本标题和简明更新内容。更换版本时使用新标签。
3. 如有普通安装包，先在干净环境安装验收。只附上经过检查的分发文件。用 `Get-FileHash -Algorithm SHA256 -LiteralPath .\文件名.exe` 计算文件指纹并写进发布说明。
4. 未准备好时保存草稿。确认可以分发后，取消预发布勾选并选择 **Publish release**。详见 [GitHub 发布管理](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)。
5. 从版本号较低的客户端点「检查更新」，核对提示的版本和打开的发布页。私库的发布内容也仅对有访问权的账号可见。

## 在客户端检查更新

- **入口**在「设置 → 关于破镜」。默认自动检查，成功后间隔 24 小时。程序关闭期间不会运行，下次启动或从休眠恢复时会核对是否到期。
- **失败重试**依次等待 15 分钟、1 小时、4 小时、24 小时，后续每天重试。遇到 GitHub 限流会遵守允许重试的时间。关闭自动检查后仍可手动检查。
- **私库授权**使用独立的 GitHub API 权限。Git 的 SSH 密钥仅用于同步源码。点「检查更新」，出现「私库授权」时打开创建令牌的链接，选择该仓库所属账号和 **Only select repositories**，仅选本仓库，权限设为 **Contents → Read-only**，填写合适的有效期。参见 [细粒度令牌管理](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) 和 [Releases 接口权限](https://docs.github.com/en/rest/releases/releases#list-releases)。
- **验证并保存**时将令牌仅粘贴到本机授权框。验证成功后加密保存，失效或到期可在「管理授权」更换或移除。移除本地授权后，如需彻底停用，请在 GitHub 一并撤销。不要把令牌写入源码、命令行、截图或安装包。也可以跳过授权，登录 GitHub 后通过浏览器查看[发布页](https://github.com/OxygenSama/BreakthroughTheMirrors/releases)。
- **发现新版**时同一版本自动提醒一次，点「查看新版」打开对应的 GitHub 页面。客户端只识别更高的三段数字正式版本，跳过草稿和预发布。更新检查不会下载或运行安装程序。
