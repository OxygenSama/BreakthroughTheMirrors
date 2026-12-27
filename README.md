# 破镜

破镜是 Windows 上的第三方雨课堂客户端，提供课程与课件查看、作业管理和 AI 问答。使用前请确认自己有权访问相应课程，并遵守学校与平台的规则。

## 在 Windows 上运行

需要 Windows x64、Node.js 22.13 或更高版本、npm 和系统的 .NET Framework 4.x 编译器。请在包含 `package.json` 的目录里打开 PowerShell。

```powershell
npm.cmd ci
npm.cmd run prepare:vault
npm.cmd test
npm.cmd start
```

- `npm.cmd ci` 按锁文件安装依赖。首次启动时需要获取 Electron 运行时，请保持网络可用。
- `prepare:vault` 从 [Vault.cs](native/Vault.cs) 编译本机凭据助手。启动时也会检查并按需编译该文件。
- 安装依赖后，可双击 [启动最新版.vbs](启动最新版.vbs) 或使用 `npm.cmd run desktop`。再次打开会唤起已有窗口。
- 桌面端的本地服务仅监听 `127.0.0.1:18963`。单独运行 `npm.cmd run start:service` 会打开独立的本地服务，默认端口为 `18961`，在终端按 Ctrl+C 可停止。

## 首次使用

1. 阅读使用须知，登录自己的雨课堂账号。登录时已存在的未完成作业不会被自动接管。
2. 需要 AI 功能时，在设置里添加 API 连接，填写服务地址、模型和密钥。按课程确认是否自动开始、保存和交卷。请在雨课堂核对结果。
3. 在「设置 → 关于破镜」管理更新。发现正式新版后可直接打开对应发布页。私有仓库需要单独授权，操作见 [GitHub 上传与发布步骤](GitHub发布.md#在客户端检查更新)。

## 本机数据与对外请求

- 桌面端将设置和运行数据放在 `%APPDATA%\破镜`，下载的课件放在设置中选定的目录。凭据、对话和更新授权通过 Windows 用户账户加密保护。诊断日志是明文，请勿一并分享本机数据。
- 启用 AI 时，相关问题、材料、转写、消息和附件会发送给所选服务。启用联网搜索时会把检索词发送给搜索服务。检查更新时访问 GitHub。
- 提交前请按 [发布步骤](GitHub发布.md) 检查暂存区。源码仓库不应包含个人设置、令牌、课堂资料、日志或编译产物。

## 源码目录

| 位置 | 内容 |
| --- | --- |
| [electron](electron) | 桌面窗口、系统集成、受限的进程间通信和更新检查 |
| [server.cjs](server.cjs) 与 [lib](lib) | 本地服务、课程与作业、模型调用、搜索和数据存储 |
| [public](public) | 界面、交互与[字体许可](public/assets/fonts/README.md) |
| [native](native) 与 [scripts](scripts) | Windows 凭据助手、构建和提交检查 |
| [test](test) | 自动化测试及合成样例 |
