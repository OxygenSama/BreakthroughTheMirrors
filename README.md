<p align="center">
  <img src="docs/logo.png" width="144" height="144" alt="破镜图标">
</p>

<h1 align="center">破镜</h1>

<p align="center">一个更高效的雨课堂第三方客户端</p>

<p align="center">
  <a href="https://github.com/OxygenSama/BreakthroughTheMirrors/releases/tag/v1.1.0"><img alt="破镜 1.1.0 正式版" src="https://img.shields.io/badge/正式版-v1.1.0-3776ad"></a>
  <img alt="源码版本 1.1.7" src="https://img.shields.io/badge/源码-v1.1.7-64748b">
  <img alt="Windows 10 及以上 x64" src="https://img.shields.io/badge/Windows-10%2B%20x64-2879bf">
  <a href="LICENSE"><img alt="许可 仅限非商业用途" src="https://img.shields.io/badge/许可-仅限非商业用途-397e75"></a>
</p>

<p align="center">
  <a href="https://github.com/OxygenSama/BreakthroughTheMirrors/releases/download/v1.1.0/BreakthroughTheMirrors-1.1.0-win-x64-Setup.exe">下载 Windows 安装包</a> ·
  <a href="docs/使用说明.md">使用说明</a> ·
  <a href="https://github.com/OxygenSama/BreakthroughTheMirrors/issues">反馈问题</a> ·
  <a href="#sponsor">赞助</a>
</p>

## 📚 课堂与随堂互动

- **登录与签到**　扫码登录雨课堂，开课后自动签到，也可以设置为延时 1 分钟签到。
- **看课件**　跟着老师同步翻页，或按页码回看前面的内容。已同步的 PPT 可以下载为 PDF。
- **随堂答题**　对照课件作答，点题目下方的页码就能跳回对应的 PPT。错过答题时间后，可在平台允许时补交。
- **AI 答题**　接入自己的 API 后，可以先看参考答案和解析，再一键填入。也可以设置自动作答，立即提交，或延时 1 分钟、5 分钟提交。
- **弹幕与投稿**　在随堂互动面板里发送文字投稿。老师开启弹幕后，也可以直接发弹幕。

![课堂预览：左侧查看水循环课件，右侧回答随堂题并查看 AI 参考答案](docs/classroom.png)

## 📝 作业

- **查看进度**　按发布时间或截止时间查看未完成作业，打开详情逐题切换，按题号定位还没作答的题目。
- **按课程设置**　为每门课单独选模型和开始时间。检测到新作业时，可以立即开始，也可以等 2、10 或 20 分钟。
- **听力与阅读**　支持听力、阅读和纯文字题目。听力录音先在电脑上转写，再把转写文本和题目一起交给模型。
- **保存与交卷**　可以只保存答案，留到自己核对后提交。自动交卷可选保存后立即交、保存 2 分钟后交，或在截止前 2～3 分钟交。
- **模拟正确率**　默认 100% 保留模型原答案。调低后，程序会随机调整部分客观题答案，实际得分以批改结果为准。

自动处理只针对登录后新检测到的作业。登录时已有的作业，以及你手动或在其他设备上开始的作业，都不会被自动接管。

![作业预览：查看听力作业的交卷倒计时，为大学英语和高等数学分别设置答题方式](docs/homework.png)

## 💬 AI 问答

- **对着 PPT 提问**　上课时点「添加当前课件」，把正在看的那一页带进对话，直接问图表、公式或例题。
- **上传学习资料**　可以上传截图、PDF 和文档，围绕同一份材料连续追问。需要查资料时可开启联网搜索。
- **按主题整理对话**　不同课程可以分开聊，常用对话可以置顶。回答中的数学公式和图形可以直接在对话里查看。

![AI 问答预览：结合位移曲线与公式讲解简谐运动的周期](docs/ai-chat.png)

## 📖 使用说明

从本页顶部下载 Windows 安装包，按向导安装后扫码登录。AI 功能需要自备 API，课堂、作业和问答可以分别选择模型。[查看配置步骤与使用说明](docs/使用说明.md)

<details>
<summary>🛠️ 从源码运行</summary>

在 Windows x64 上安装 Git、Node.js 24 LTS（建议使用 24.15.0 及以上的 24.x 版本）、npm 和 .NET Framework 4.x 编译器，然后在 PowerShell 中运行以下命令。

```powershell
git clone https://github.com/OxygenSama/BreakthroughTheMirrors.git
Set-Location BreakthroughTheMirrors
npm.cmd ci
npm.cmd start
```

从源码启动时，标题栏会标明「开发版」。开发版的登录、API 连接和设置保存在 `%APPDATA%\破镜-开发版`，与正式版分开。首次使用需要重新登录。「开发版开机自启动」默认关闭，打开后会在登录 Windows 时从本地项目启动并最小化到托盘。开发版可以检查更新，运行的始终是本地源码。

用 `npm.cmd run restart:dev` 重启开发版。要直接回到作业列表，运行 `npm.cmd run restart:dev -- --homework`。有任务在运行、正在编辑试卷或设置尚未保存时，命令会保留当前窗口。

运行测试用 `npm.cmd test`。在已安装依赖的源码目录，分别运行 `npm.cmd run build:main` 和 `npm.cmd run build:renderer`，再用 `node dist/desktop/server.cjs` 验证本地服务和页面。两条构建命令共用 `dist/desktop/`，产物仍依赖项目的 `node_modules/`。

发版前用 `npm.cmd run check:release` 检查 Git 暂存区中的源码和资源。制作安装包需要干净的工作区和 NSIS 3，运行 `npm.cmd run build:installer`。

</details>

## 📄 使用与许可

破镜是独立开发的雨课堂第三方客户端。请遵守学校和平台规定，只使用有权访问的课程资料。使用 AI 时，相关题目、课件、听力转写和附件会发送到你选择的模型服务。

本项目采用[《破镜非商业软件许可协议 1.0》](LICENSE)，**禁止商用**。私人自用的修改无需公开。对外分发或提供在线服务时，须按同一协议公开完整对应源码。第三方组件和[字体](public/assets/fonts/README.md)沿用各自的许可。

<a name="sponsor"></a>

## ☕ 赞助

<p align="center">
  <a href="docs/wechat-tip.png"><img src="docs/wechat-tip.png" width="360" alt="微信赞赏码"></a>
</p>
