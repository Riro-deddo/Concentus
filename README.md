# Concentus · 和声

**一个在本机调度多个 AI 模型的工作台。** 你可以让它们各答一份、围绕同一份方案讨论，或接着前一个模型没写完的地方继续。

由 [Riro-deddo](https://github.com/Riro-deddo) 和 [RS0077](https://github.com/RS0077) 共同开发　·　[English](README.en.md)　·　[使用手册](docs/guide.md)　·　[发行说明](https://github.com/Riro-deddo/Concentus/releases/latest)

![Concentus 中文工作台，输入任务后可以选择参与模型、主模型、检验模型和调用预算](docs/workbench.png)

## 下载与试用

| 平台 | 下载 | 如何打开 |
| --- | --- | --- |
| Windows 10 / 11 x64 | [安装版](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Setup-x64.exe) · [免安装版](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Windows-x64.zip) | 从开始菜单启动，或将 ZIP 完整解压后运行 `Concentus.exe` |
| macOS 14+ | [通用版 DMG](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-macOS.dmg) | Apple 芯片与 Intel 共用一份安装包，拖入「应用程序」后打开 |
| 浏览器版 | [版本号对应的 ZIP](https://github.com/Riro-deddo/Concentus/releases/latest) | 准备 Node.js 22.12+，解压后运行 `node server/index.mjs --open` |

桌面版自带 Node.js。Windows 版尚未签名，macOS 版使用临时签名，尚未公证。请从发行页下载并核对 [SHA-256 校验值](https://github.com/Riro-deddo/Concentus/releases/latest/download/SHA256SUMS.txt)。从 v0.23.0 起可以在「设置」里检查更新。

> **v0.31.0**　打开「工作区 → 项目文件夹 → 协作留言板」，给所有成员留言，或 @ 某个模型。可以只把消息留在本机，也可以授权一次回复或限定次数的自动讨论。成员离线时保留未读，结论可置顶并加入下一个任务。[使用说明](docs/guide.md#协作留言板) · [更新说明](docs/releases/v0.31.0.md)

第一次打开，点 **我的模型 → 离线演练 → 开始演练**。这条路径使用内置示例，无需账号，也不会调用模型。准备好后，在「我的模型」选用已连接的型号，输入任务，发送前核对参与者和预计调用次数。

## 同一个问题，四种做法

假设你要为一场周末读书会做报名页。

| 模式 | 你可以这样用 | 会发生什么 |
| --- | --- | --- |
| 单模型 | 写一段 80 字的活动介绍 | 一个模型独立回答 |
| 并行对比 | 给我几种不同风格的标题 | 各模型独立作答，可以并排比较差异 |
| 并行协作 | 同时考虑文案、报名流程和无障碍体验 | 主模型分工，成员提出建议并相互回应，由指定模型检验汇总 |
| 模型接力 | 继续写完活动手册 | 接近本棒的输出预算且工作未完成时，下一棒接收正文和待办。提前完成就停止 |

协作可选仅分工、逐轮讨论、实时讨论或匿名互评。实时讨论会根据本机资源和服务商反馈调节并发，达成共识或用完调用预算后进入检验。接力预算按每棒输出 Token 计算，无法读取账号剩余额度。

- **继续追问**　可以更换模型。独立对比可逐份选择回答，协作和接力默认带上最终答复。长对话会节选。
- **从断点继续**　意外退出后，在首页或历史记录查看已完成的步骤。核对复用内容、剩余模型和调用上限后再继续。生成到一半的回复需要重新请求。
- **常用组合**　保存模型搭配、角色和执行方式。想沿用同一套分工处理新问题，载入组合即可。

## 一边看网页，一边改项目

在桌面端点右上角的浏览器图标，拖动分隔线调整宽度。可以打开参考网页，也可以手动输入已经运行的开发地址，例如 `localhost:5173`。收起侧栏会保留标签页。

![Windows 客户端示例，右侧选中读书会网页中的一句话，左侧核对来源、选段并添加批注](docs/browser-preview.png)

1. 在右侧选中网页正文，点 **引用**。检查选段和来源域名，写下「把这句改成更适合第一次来的读者的邀请」。
2. 点 **加入草稿**，把选段和批注放进新任务、追问或工作区。你可以继续编辑，发送时再交给模型。
3. 在 **工作区** 选择项目和允许分享的文件。先审阅差异，再决定是否应用修改。项目记忆按文件夹分开保存，只有勾选「本次共享项目记忆」才会随该次任务发送。

浏览器获得焦点时，用 Windows 的 `Ctrl` 或 macOS 的 `⌘` 配合 `L`、`T`、`W`、`R`，分别定位地址栏、新建标签、关闭标签和刷新。更多细节见 [Windows](docs/windows.md) 和 [macOS](docs/macos.md) 使用说明。

## 连接已有账号

| 接入方式 | 使用方法 |
| --- | --- |
| [本机客户端](docs/guide.md#本机客户端) | 自动检测 Codex、Antigravity、Claude Code、Gemini CLI、Qwen Code 和 Ollama。已连接的客户端直接点「选用」 |
| 网页版 | 在 DeepSeek、豆包、Kimi 官网登录。手动发送任务，再选中回答点「引用」或粘贴回对应步骤，核对后提交 |
| API | 配置厂商或 OpenRouter 的 API Key，按可用模型自动调用。聊天订阅和 API 额度可能分开计费 |
| 账号登录 | 支持本机 Open WebUI 和华为云盘古 IAM。其他网站的密码请只在对应官网输入 |

在 Windows x64 和 Mac 上，可以直接安装缺少的命令行组件。Concentus 下载并校验指定版本的官方包，仅写入当前用户的 `~/.concentus/clients`，不做全局安装。Ollama 无需登录，Windows 下载约 1.81 GB，安装后启动本机服务，模型另行下载。

桌面侧栏有独立的登录资料，连接页和任务页共用这份资料。网页回填只加入选中文字，方便保留 JSON 等格式。贴错任务原文或重复提交实时讨论中已有的观点时，界面会提醒你。

模型库默认每日同步。智能榜在有评分时展示 Artificial Analysis 综合智能指数前 30 名。可用权限以实际连接为准。详见[模型库与智能榜](docs/guide.md#模型库与智能榜)和[接入账号](docs/guide.md#接入账号)。

## 数据留在哪里

工作区快照仅包含本次修改涉及的文件。快照与密钥保存在本机应用数据目录，同一系统账号可以读取。每个项目最多保留最近 30 天内的 20 批快照，支持手动删除。请另行备份整个项目。

- 任务历史、常用组合和项目笔记以明文保存在本机配置中。最近记录和未完成断点各保留最多 20 条，受本机空间限制。追问记录有独立的上下文副本，删除原记录后仍需单独清理后续记录。
- 「设置 → 本机保存草稿」默认关闭。开启后，任务、追问和工作区输入会以明文保存 7 天，含插入的文件文字和网页引用。桌面端待审修改需单独确认暂存，恢复后仍须确认写入。
- API Key 由本机服务保存在内存中。网页登录状态由对应浏览器管理。引用仅在你操作时提取所选正文，不自动附加地址栏路径和查询参数。
- 选择云端模型会把任务和相关上下文发送给对应服务商。并行协作、接力和追问可能把一个模型的输出交给另一个模型。请在发送前检查文件、选段和参与者。

## 源码运行与桌面构建

使用 Node.js 22.12 或更高版本。

```sh
git clone https://github.com/Riro-deddo/Concentus.git
cd Concentus
npm ci
npm run build
npm test
npm start
```

`npm start` 打开浏览器版。要使用原生侧边浏览器，请在 Windows 运行 `npm run desktop:windows` 或在 Mac 运行 `npm run desktop:macos`。构建要求见 [Windows 指南](docs/windows.md#building-on-windows) 和 [macOS 指南](docs/macos.md)。

[架构与参考项目](docs/design.md) · [模型库维护](docs/maintenance.md) · [构建与发布](docs/releases.md) · [反馈问题](https://github.com/Riro-deddo/Concentus/issues)

## 署名与许可

- [Riro-deddo](https://github.com/Riro-deddo) 开发了多模型协作、项目记忆和客户端更新功能。
- [RS0077](https://github.com/RS0077) 改进了[网页回复回填](https://github.com/Riro-deddo/Concentus/pull/1)，并加入了[连续追问](https://github.com/Riro-deddo/Concentus/pull/2)和[桌面侧栏浏览器](https://github.com/Riro-deddo/Concentus/pull/3)。

Copyright © 2026 [Riro-deddo](https://github.com/Riro-deddo)

本项目采用 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)，包含针对特定主体的使用限制。详见[许可原文](LICENSE)及[第三方声明](THIRD_PARTY_NOTICES.md)。
