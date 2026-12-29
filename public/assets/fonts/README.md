# 破镜的界面字体

本目录的字体均采用 SIL Open Font License 1.1。每个项目的版权和完整许可与字体一同保留。应用从本机按需加载 WOFF2，无需在系统中安装字体。以下对应关系用于 Windows 上的近似排印。Apple 平台优先使用系统字体。

| 用途                 | 文件与上游版本                                                                                                                                                                                                      | 授权                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 常规西文、数字和计时 | [San Grotesque](https://github.com/BarclaySoftware/SanGrotesque/tree/0e68c8786dc8ce2167a024295eced76d125ed70f) · `SanGrotesque.woff2` · 100–900                                                                     | [San Grotesque Project Authors](SanGrotesque-OFL.txt) |
| 大标题与西文斜体     | [Inter 4.1](https://github.com/rsms/inter/tree/v4.1/docs/font-files) · `InterVariable.woff2` 和 `InterVariable-Italic.woff2` · 100–900 · 光学尺寸 14–32                                                             | [Inter Project Authors](Inter-OFL.txt)                |
| 简体汉字及全角标点   | [思源黑体 CN 2.005](https://github.com/adobe-fonts/source-han-sans/blob/a4f7cf94edfb9d7ffbdfc4841de276358bd7e0f2/Variable/WOFF2/OTF/Subset/SourceHanSansCN-VF.otf.woff2) · `SourceHanSansCN-VF.otf.woff2` · 250–900 | [Adobe](SourceHanSansCN-OFL.txt)                      |

San Grotesque 基于 Pretendard Std 和 Inter，目标是匹配 SF Pro Text 的字宽。使用上游完整字形和特性，不按界面文案裁剪。各页面共用同一套西文排印。西文标题使用 Inter 的自动光学尺寸，计时使用等宽数字，正文使用比例数字，代码保留等宽字体。

Windows 采用思源黑体 CN 与 98% 等比字面。普通中文正文用 530，AI 问答正文用 550，标签用 580，标题和强调文字用 670。各档共用同一个可变字体文件，按中文字体的 wght 轴独立设置。西文与数字使用 430、530、630 三档。客户端不复制或分发 Windows 与 Apple 的系统字体。

## 复现 San Grotesque

在上表固定的源码目录中使用 [fontc 2.0.1](https://github.com/googlefonts/fontc/releases/tag/fontc-v2.0.1)、Python 3.12、FontTools 4.69.1 和 Brotli 1.2.1。以下命令仅用于重建该文件，运行破镜时无需安装这些工具。

```powershell
$env:SOURCE_DATE_EPOCH = '1784037487'
fontc -o SanGrotesque.ttf -b build sources/SanGrotesque.designspace
python -c "from fontTools.ttLib.woff2 import compress; compress('SanGrotesque.ttf', 'SanGrotesque.woff2')"
```

另两个上游的 WOFF2 原样保留。SHA-256 校验值如下。

```text
631dc4d1c97370e7f751cdeba11f99c60aaa9c928a41da3a8f63bf2e8f3e3a85  SanGrotesque.woff2
693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3  InterVariable.woff2
e564f652916db6c139570fefb9524a77c4d48f30c92928de9db19b6b5c7a262a  InterVariable-Italic.woff2
7087698d52240614659957608d8c4ad446759aee3208409dc9f566412e7af8f4  SourceHanSansCN-VF.otf.woff2
```
