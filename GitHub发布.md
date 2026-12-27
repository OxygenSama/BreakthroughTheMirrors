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

以下命令在 `desktop-client` 中执行。示例假定要从 0.2.243 升到 0.2.244。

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
git commit -m "减少 AI 输出时的重复绘制，保留历史消息选区和代码滚动位置，更新到 0.2.244"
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

## 制作签名更新包

从 0.2.229 起，Windows x64 桌面端可以安装签名的应用更新包。首次从更早版本迁移时，请先按 [源码说明](README.md#在-windows-上运行) 启动新版。第一次安装仍需要完整的桌面运行环境。

在发布用的 Windows 账户下，确认提交已经过审查、`git status --short` 没有输出，再运行以下命令。

```powershell
npm.cmd run check:publisher
npm.cmd run build:update
$version = (Get-Content -LiteralPath .\package.json -Raw -Encoding utf8 | ConvertFrom-Json).version
Get-FileHash -LiteralPath ".\dist\BreakthroughTheMirrors-$version-win-x64.pjupdate" -Algorithm SHA256
```

- 构建脚本检查 Git 暂存区，从通过检查的 Git 对象生成 [Electron ASAR](https://www.electronjs.org/docs/latest/tutorial/asar-archives)，验证签名后输出 `dist\BreakthroughTheMirrors-版本号-win-x64.pjupdate`。不要更改文件名。发布包不含本机资料、测试、依赖目录或私钥。
- `lib/update-key.cjs` 保存客户端信任的 Ed25519 公钥。发布私钥只存放在 `%LOCALAPPDATA%\BreakthroughTheMirrors\Publishing\publisher-v1.enc`，由 Windows 当前账户加密保护。请妥善备份该账户和系统恢复资料。单独拷贝密钥文件到新账户通常无法解密。不要将该目录提交、上传或作为附件发送。
- 克隆仓库、日常发布和换电脑时都不要重新初始化密钥。`node scripts/publisher.cjs --initialize` 只用于建立独立发行渠道时首次配置，已有配置会拒绝覆盖。私钥丢失或需要更换时，请通过受信任的完整版本分发新公钥，旧客户端无法直接接受换钥后的更新。
- 更新包复用已有的 Electron、运行依赖及本地凭据助手。变更这些组件时，请提供新的完整运行环境及说明。若以后制作普通安装包，基础程序需保留 `electron/entry.cjs`、`package-lock.json`、`native/Vault.cs` 和公钥，凭据助手与图标放在解包目录。

## 准备好分发文件后再发布

1. 打开 [新建 Release](https://github.com/OxygenSama/BreakthroughTheMirrors/releases/new)，选定上一步已验证的提交。若目标是 main，请先确认分支顶端仍然是这个提交。
2. 创建与软件版本对应的标签，例如 `v0.2.244`。填写版本标题和简明更新内容。更换版本时使用新标签。
3. 将对应版本的 `.pjupdate` 作为发布附件上传，核对版本、文件名、大小和 SHA-256。另有普通安装包时，先在干净环境验收，再附上安装包和校验值。不要把私钥、令牌或用户目录一起上传。
4. 未准备好时保存草稿。确认可以分发后，取消预发布勾选并选择 **Publish release**。详见 [GitHub 发布管理](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)。
5. 在支持签名更新的较低版本中点「检查更新」，依次核对下载、安装、稍后重启、下一次启动后的版本号。再验证关闭自动更新后的手动检查。私库的发布内容仅对有访问权限的账号可见。

## 在客户端检查更新

- **入口**在「设置 → 关于破镜」。默认启用自动更新，检查成功后间隔 24 小时。程序关闭期间不会运行。下次启动、从休眠恢复或回到窗口时会核对是否到期。关闭开关后仍可手动检查，发现新版再点「安装更新」。
- **失败重试**依次等待 15 分钟、1 小时、4 小时、24 小时，后续每天重试。检查或下载期间中断退出，下一次启动将这次中断计作一次失败。关闭开关会取消尚未完成的自动下载，主动取消不计入失败。
- **服务器等待时间**从收到响应时算起。若 GitHub 限流或临时维护并指定等待时间，自动检查与手动重试均需等到允许的时间。系统时间调回到更早的日期后，应用按剩余间隔重新安排检查。
- **私库授权**使用独立的 GitHub API 权限。Git 的 SSH 密钥仅用于同步源码。点「检查更新」，出现「私库授权」时打开创建令牌的链接，选择该仓库所属账号和 **Only select repositories**，仅选本仓库，权限设为 **Contents → Read-only**，填写合适的有效期。参见 [细粒度令牌管理](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) 和 [Releases 接口权限](https://docs.github.com/en/rest/releases/releases#list-releases)。
- **验证并保存**时将令牌仅粘贴到本机授权框。验证成功后加密保存，失效或到期可在「管理授权」更换或移除。移除本地授权后，如需彻底停用，请在 GitHub 一并撤销。不要把令牌写入源码、命令行、截图或安装包。也可以跳过授权，登录 GitHub 后通过浏览器查看[发布页](https://github.com/OxygenSama/BreakthroughTheMirrors/releases)。
- **发现新版**后，客户端只处理更高的三段数字正式版本，跳过草稿和预发布。下载前会核对 [GitHub 附件元数据](https://docs.github.com/en/rest/releases/assets#get-a-release-asset)。没有匹配附件或新版本需要不同运行环境时，点「查看新版」打开发布页。
- **静默安装**会校验附件 SHA-256、发布签名、版本及运行环境，写入独立的本机版本目录。不会执行发布页里的安装程序。校验失败时保留现有版本，稍后可重试。
- **重启生效**可选「稍后」或「立即重启」。上课、等待自动开始、答题、部署听力模型或生成回复时会推迟更新重启。重启前会确认草稿已保存。若第一次启动新版时未能完成页面加载，下次打开会恢复上一个可用版本。已回退的同一版本需主动点「重试安装」。
