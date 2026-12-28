# GitHub 上传与发布步骤

日常开发使用 [公开仓库的 main 分支](https://github.com/OxygenSama/BreakthroughTheMirrors/tree/main)。推送源码或发布预发布版不会触发自动更新。客户端只接收版本号更高的正式 Release。提交历史和附件可供公众下载，请先检查文件内容和提交署名。

## 第一次在另一台电脑上取源码

下载源码可以直接使用 HTTPS。维护者如需推送，可为有写入权限的 GitHub 账号配置 [SSH 密钥](https://docs.github.com/en/authentication/connecting-to-github-with-ssh)，再从一个新目录执行以下命令。首次连接时请对照 [GitHub 公布的主机指纹](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints)。

```powershell
git clone --branch main git@github.com:OxygenSama/BreakthroughTheMirrors.git desktop-client
Set-Location -LiteralPath .\desktop-client
npm.cmd ci
npm.cmd run prepare:vault
```

在 GitHub 的 [邮件设置](https://github.com/settings/emails) 查看账号专属的 `noreply` 地址。用 `git config --local user.name` 和 `git config --local user.email` 检查当前仓库的提交署名，必要时在命令末尾加上所需值进行设置。请使用公开昵称和账号专属的 [GitHub 隐私邮箱](https://docs.github.com/en/account-and-profile/reference/email-addresses-reference)。提交记录也包含姓名和邮箱。

## 日常上传

以下命令在 `desktop-client` 中执行。本次只发布测试版 0.2.252，保留它用于后续升级验收。下文用 0.2.253 举例说明下一次正式发布。

### 1. 核对仓库并同步

```powershell
git status -sb
git remote get-url origin
git pull --ff-only origin main
```

应当位于 main，远端应当指向本项目。请在工作区干净时拉取。出现分叉或未保存的修改时，先检查差异并保留自己的工作，避免强推或覆盖本地文件。

### 2. 完成修改和版本登记

先核对 `package.json` 的版本号。已是目标版本时跳过下面的命令。需要递增补丁版本时，在工作区干净时执行一次，然后修改相关源码。

```powershell
npm.cmd version patch --no-git-tag-version
```

这会更新 `package.json` 和 `package-lock.json`，不会生成提交或标签。把 `public/index.html` 中 `id="about-version"` 对应的数字同步为新版本，并在「更新历史」补充用户能看到的变化。仅维护文档时可以保留现有版本。

测试版在 `package.json` 使用 `"releaseChannel": "preview"`，发布正式版时移除这个字段。两个渠道都使用三段数字版本号。不要仅把同一版本的预发布标志取消，否则已安装它的用户收不到升级。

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
git commit -m "准备破镜 0.2.252 测试版"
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

前两条输出的提交哈希应相同。浏览器打开 [main](https://github.com/OxygenSama/BreakthroughTheMirrors/tree/main)，确认文件和提交说明符合预期。

## 制作签名更新包

Windows x64 桌面端从 0.2.229 起可安装签名的应用更新包。首次使用或从更早版本迁移时，请先按 [运行说明](README.md#下载-windows-x64-版) 下载并解压完整 ZIP。

在发布用的 Windows 账户下，确认提交已经过审查、`git status --short` 没有输出，再运行以下命令。

```powershell
npm.cmd run check:publisher
npm.cmd run build:update
npm.cmd run build:portable
$version = (Get-Content -LiteralPath .\package.json -Raw -Encoding utf8 | ConvertFrom-Json).version
Get-FileHash -LiteralPath ".\dist\BreakthroughTheMirrors-$version-win-x64.pjupdate" -Algorithm SHA256
Get-FileHash -LiteralPath ".\dist\BreakthroughTheMirrors-$version-win-x64.zip" -Algorithm SHA256
```

- `build:update` 检查 Git 暂存区，从通过检查的 Git 对象生成 [Electron ASAR](https://www.electronjs.org/docs/latest/tutorial/asar-archives)，验证签名后输出 `dist\BreakthroughTheMirrors-版本号-win-x64.pjupdate`。不要更改文件名。更新包不含本机资料、测试、依赖目录或私钥。
- `build:portable` 在独立目录按锁文件安装依赖，生成 `dist\BreakthroughTheMirrors-版本号-win-x64.zip`。解压后直接运行 EXE，检查版本、更新状态及首次启动。ZIP 中保留 Electron 许可、图标、凭据助手和运行依赖。客户端验证的是更新包签名，ZIP 和 EXE 没有 Windows 代码签名。
- `lib/update-key.cjs` 保存客户端信任的 Ed25519 公钥。发布私钥只存放在 `%LOCALAPPDATA%\BreakthroughTheMirrors\Publishing\publisher-v1.enc`，由 Windows 当前账户加密保护。请妥善备份该账户和系统恢复资料。单独拷贝密钥文件到新账户通常无法解密。不要将该目录提交、上传或作为附件发送。
- 克隆仓库、日常发布和换电脑时都不要重新初始化密钥。`node scripts/publisher.cjs --initialize` 只用于建立独立发行渠道时首次配置，已有配置会拒绝覆盖。私钥丢失或需要更换时，请通过受信任的完整版本分发新公钥，旧客户端无法直接接受换钥后的更新。
- 更新包复用已有的 Electron、运行依赖及本地凭据助手。变更这些组件时，请提供新的完整运行环境及说明。若以后制作普通安装包，基础程序需保留 `electron/entry.cjs`、`package-lock.json`、`native/Vault.cs` 和公钥，凭据助手与图标放在解包目录。

## 准备好分发文件后再发布

1. 打开 [新建 Release](https://github.com/OxygenSama/BreakthroughTheMirrors/releases/new)，选定上一步已验证的提交。若目标是 main，请先确认分支顶端仍然是这个提交。
2. 本次测试版使用标签 `v0.2.252`。填写版本标题和简明更新内容。后续正式版使用更高版本的新标签，例如 `v0.2.253`。
3. 将同一提交生成的 Windows ZIP 和 `.pjupdate` 上传为发布附件，核对版本、文件名、大小和 SHA-256。不要上传私钥、令牌或用户目录。
4. 测试版勾选 **Set as a pre-release**，不设为 Latest。正式版取消预发布勾选。确认附件齐全后选择 **Publish release**。详见 [GitHub 发布管理](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)。
5. 退出正在运行的开发版，从独立目录启动已解压的 0.2.252 测试版。在「设置 → 关于破镜」点「检查更新」。尚无更高的正式版时应显示「暂无新的正式版」。保留该解压目录和测试版发布记录。
6. 日后发布更高的正式版时，用保留的测试版验证新版提醒、手动安装和自动更新，检查下载、安装、稍后重启及重启后的版本。通过后再到 Releases 页面核对测试版本号，删除对应的预发布记录和附件，保留源码与提交记录。

## 在客户端检查更新

- 「设置 → 关于破镜」中的**自动检查更新**和**自动更新**默认都开启。每次检查成功后间隔 24 小时。程序退出后暂停检查，启动、从休眠恢复或回到窗口时会核对是否到期。
- **只接收提醒**时，保留「自动检查更新」，关闭「自动更新」。发现新版后，弹窗可选「稍后」或「安装更新」。已完成后台安装的版本会提示重启。
- **手动更新**时，可在设置中关闭「自动检查更新」，也可在更新弹窗中取消勾选。取消勾选并关闭弹窗后，应用会提示可在设置里手动更新。点「检查更新」即可查询新版，再点「安装更新」。关闭自动检查期间，「自动更新」会关闭并变灰。重新开启自动检查后，「自动更新」恢复原来的选择。
- **失败重试**依次等待 15 分钟、1 小时、4 小时、24 小时，后续每天重试。检查或下载期间中断退出，下一次启动将这次中断计作一次失败。关闭开关会取消尚未完成的自动下载，主动取消不计入失败。
- **服务器等待时间**从收到响应时算起。若 GitHub 限流或临时维护并指定等待时间，自动检查与手动重试均需等到允许的时间。系统时间调回到更早的日期后，应用按剩余间隔重新安排检查。
- **公开更新**直接查询 [GitHub 发布页](https://github.com/OxygenSama/BreakthroughTheMirrors/releases)。客户端不读取旧版更新凭据，也不需要 GitHub 账号。仅有测试版或同版本时，检查结果为「暂无新的正式版」。
- **发现新版**后，客户端只处理更高的三段数字正式版本，跳过草稿和预发布。下载前会核对 [GitHub 附件元数据](https://docs.github.com/en/rest/releases/assets#get-a-release-asset)。没有匹配附件或新版本需要不同运行环境时，点「查看新版」打开发布页。
- **静默安装**会校验附件 SHA-256、发布签名、版本及运行环境，写入独立的本机版本目录。不会执行发布页里的安装程序。校验失败时保留现有版本，稍后可重试。
- **重启生效**可选「稍后」或「立即重启」。上课、等待自动开始、答题、部署听力模型或生成回复时会推迟更新重启。重启前会确认草稿已保存。若第一次启动新版时未能完成页面加载，下次打开会恢复上一个可用版本。已回退的同一版本需主动点「重试安装」。
