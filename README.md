# <img src="public/mark.svg" width="36" height="36" align="middle" alt=""> Concentus · 和声

[中文](#中文)　·　[English](#english)

<a id="中文"></a><a id="chinese"></a>

**在本机连接多个 AI 模型，比较回答、分工讨论，或让下一个模型接着写。**

**[打开和声网页版 · 免安装](https://riro-deddo.github.io/Concentus/)**

首页默认「自动」。登录 OpenRouter、选好模型，每个任务确认一次，和声就会自动发送并收集回答。授权仅在当前页面有效，刷新后需重新授权。

想让 DeepSeek、豆包或 Kimi 自动协作？打开「连接模型 → 国内模型」，按指引把单独计费的官方 API 接到[个人网关](gateway/README.md)。也可接入兼容网关，或选「手动使用官网」自行发送和回填。

共同开发者 [Riro-deddo](https://github.com/Riro-deddo) & [RS0077](https://github.com/RS0077) · [下载](#download) · [使用手册](docs/guide.md) · [所有版本](https://github.com/Riro-deddo/Concentus/releases)

**v0.33.17 · 网页版 API 接入与多模型协作**

- **让模型互相审阅。** 选两个模型做「并行对比」，看它们各自的答案。切到「协作讨论」，模型会先独立作答，再交叉审阅，最后由检验模型汇总。也可选「自动」或「模型接力」。
- **发送前看清内容和预算。** 核对接收方、附件文本、共享留言和最多调用次数。可以限制 API 总输出，输入也可能计费。讨论和接力会把先前的回答或节选交给后续模型。
- **自己决定保留什么。** 在自己的设备上可选择[记住符合条件的网关 30 天](docs/guide.md#pages)。刷新会重连，发送任务仍需确认，断开即忘记。组合与历史可用独立口令加密保存。需要自定义代理、隐私检查、本机客户端或项目工作区，请使用桌面版。

[本版更新说明](docs/releases/v0.33.17.md) · [上一版](docs/releases/v0.33.16.md) · [质量评测](docs/quality.md)

![和声工作台，可选择模型、分工与调用预算](docs/workbench.png)

<a id="download"></a>

## 下载与试用

| 平台 | 下载 | 首次启动 |
| --- | --- | --- |
| Windows 10 / 11 x64 | [安装版](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Setup-x64.exe) · [免安装版](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Windows-x64.zip) | 从开始菜单启动，或完整解压 ZIP 后运行 `Concentus.exe`。 |
| macOS 14+ | [通用版](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-macOS.dmg) | 将应用拖入「应用程序」。Apple 芯片和 Intel 共用一个安装包。 |
| 免安装网页版 | [直接打开](https://riro-deddo.github.io/Concentus/) | 连接 API 自动执行，或手动使用官网。无需安装 Node.js。 |
| 本机浏览器版 | [版本压缩包](https://github.com/Riro-deddo/Concentus/releases/latest) | 安装 Node.js 22.12+，解压后运行下方命令。 |

```sh
node server/index.mjs --open
```

桌面版自带 Node.js。从 v0.23.0 起，可在「设置」中检查更新。Windows 版尚未签名，macOS 版使用临时签名，未经 Apple 公证。下载后请核对 [SHA-256 校验值](https://github.com/Riro-deddo/Concentus/releases/latest/download/SHA256SUMS.txt)。

以下介绍桌面版与本机浏览器版。免安装版请看[网页版指南](docs/guide.md#pages)。

**先试用，无需账号。** 点 **我的模型 → 离线演练 → 开始演练**。演练使用内置示例，不会调用模型。

**开始真实任务。** 在「我的模型」选用已连接的模型。新建任务，点「＋」添加文件或引用。确认发送前，核对参与模型、共享内容和预计调用次数。

## 多个任务怎么切换

排队时请保持窗口打开。可单独取消排队或停止运行中的任务。刷新或退出后不会自动重发，有断点的普通任务可从历史记录确认续跑。临时任务不写入历史，已经发出的请求即使停止也可能计费。

## 同一个问题，五种做法

假设你要为周末读书会做一个报名页。

| 模式 | 示例 |
| --- | --- |
| **自动** | 写邀请时只用一个模型，比较报名方案时再请第二个模型核对。 |
| **单模型** | 让一个模型写一段 80 字的活动介绍。 |
| **并行对比** | 让各模型独立拟标题，并排比较风格和措辞。 |
| **并行协作** | 各自检查报名流程，再讨论无障碍问题，最后由指定模型检验。 |
| **模型接力** | 编写活动手册时，若当前模型接近本棒的输出上限仍未写完，下一棒接收草稿和待办。写完就停止。 |

### 两份回答差在哪

同一道库存题，千问算出还剩 **81 个**杯子，Codex 算出 **87 个**。对照算式就能看出，退回的杯子里有 3 个还能卖，千问把它们从库存里减掉了，Codex 则加回了库存。

![千问和 Codex 对同一笔退货的计算过程](docs/answer-compare.png)

「并行对比」或「并行协作」结束后，点 **查看差异**，任选两份回答或首轮提案。用上下箭头逐处核对，或点 **只看数字变化** 筛选段落。切换到 **全部内容** 查看上下文，**原文** 保留 Markdown 和空白。对比在本机完成，不调用模型。

### 自动模式怎么选

「自动」先按问题难度确定人数，再从已选模型中参考任务类型、本机校验记录、成功次数和响应速度选择答题者与检验者。记录不足时，明确的小参数量标记只是一项参考，同分时保留候选顺序。指定的附件接收人会保留。直接任务通常调用 1 次，两人协作通常 3 至 5 次，三人协作通常 4 至 7 次。并行协作可根据以往分工是否有效自动选主模型，也可手动指定。

只对能明确判断的要求检查 JSON 语法、单行、长度和简单四则等式。若直接任务有合适的备选，发送前会列出模型名和最多调用次数。可取消复核。开启后，校验失败最多再调用一次，只发原题和纠错提示。含附件、历史问答、手动网页步骤或已设置任务预算的任务不会追加调用。

执行记录保留当时的候选排序和附件指定关系。接力会区分主动交接与输出截断。被本地校验拦截的步骤不增加调用次数。导出 Markdown 也会包含说明。旧记录缺少的发送信息会标为未确认。

在「设置 → 本地存储 → 模型能力档案」查看或清空统计。档案只保留本机汇总，最多 256 条模型与类别记录，不保存题目和回答。通过格式或算式校验不能证明事实正确。

### 为什么改了答案

新建逐轮讨论、实时讨论或匿名互评时，所有首答结束后才共享本轮观点。出现分歧或一致意见缺少依据时，实时讨论可安排反例检查。没有新内容时可提前检验。「仅分工」仍按主模型的安排执行。接力按每棒输出 Token 设置预算，无法读取账号剩余额度。

展开「协作依据」可查阅引用、分歧、待核实项和逐轮修订。两份首答引用同一份材料，只算一份匹配资料。匹配说明原文在哪里，来源独立性和事实准确性仍需人工判断。用 `npm run quality` [离线回放](docs/quality.md)，无需账号或模型额度。

- **继续追问**
  可更换模型。并行对比可勾选要引用的回答，协作和接力默认引用最终答复。长对话可能节选。

- **任务留言板**
  所有模式都能记私密笔记。选择要分享的内容和成员，另行确认预算后再让模型讨论。[使用手册](docs/guide.md#任务留言板)

- **从断点继续**
  意外退出后，在首页或历史记录核对已完成步骤、剩余模型和调用上限。中断的回答需要重新请求。

- **常用组合**
  保存模型搭配、角色和执行方式，下次载入后就能处理新问题。

## 一边看网页，一边改项目

点桌面端右上角的浏览器图标，或点标签栏的 **＋**。在搜索框输入网址或本机开发地址，例如 `localhost:5173`。拖动分隔线调整宽度，收起侧栏会保留标签页。

![新标签页的搜索框和三个入口](docs/browser-home.png)

- **侧边聊天**
  回到当前任务或追问草稿。要找以前的对话，点 **… → 搜索任务**。

- **工作区**
  打开项目后，在新标签页输入文件名或相对路径。选中结果会定位到文件的预览按钮，文件不会自动勾选或发给模型。

  打开「仅搜项目」可排除网页结果。搜索会显示匹配数和已收录范围，结果较多时可在工作区查看全部匹配。

- **打开文件**
  在本机预览 UTF-8 文本或 PNG、JPEG、WebP 图片，按 `Esc` 返回。[新标签页使用说明](docs/guide.md#浏览器新标签页)

![从网页选取读书会文案并核对引用](docs/browser-preview.png)

1. 在右侧选中网页正文，点 **引用**。核对选段和显示的来源，加一句「请把邀请改得更适合第一次来的读者」。

2. 点 **加入草稿**，把选段和批注放进新任务、追问或工作区。发送前可以继续编辑。

3. 在 **工作区** 打开项目，查看文件推荐理由并选择共享范围。审阅差异后再决定是否应用修改。项目记忆按文件夹分开保存，只有勾选 **本次共享项目记忆** 才会随该次任务发送。

浏览器获得焦点时，用 Windows 的 `Ctrl` 或 macOS 的 `⌘` 配合 `L`、`T`、`W`、`R`，分别定位搜索框或地址栏、新建标签、关闭标签和刷新网页。

## 连接已有账号

| 接入方式 | 使用方法 |
| --- | --- |
| [本机客户端](docs/guide.md#本机客户端) | 自动检测 Codex、Antigravity、Claude Code、Gemini CLI、Qwen Code 和 Ollama。已连接的客户端点「选用」。 |
| [网页版](docs/guide.md#网页版) | DeepSeek、豆包、Kimi 可单选，也可选两到三家并行对比或按编号接力。在官网登录并手动发送，点站点名跳回对应步骤，粘贴回答并核对后提交。 |
| API | 配置厂商或 OpenRouter 的 API Key 后可自动调用。聊天订阅和 API 额度可能分开计费。 |
| 账号登录 | 支持本机 Open WebUI 和华为云盘古 IAM。其他网站的密码只在对应官网输入。 |

**在浏览器里切换任务**　侧栏收起时，点顶部的任务数，优先查看 **待操作** 的任务。切回对话会回到刚才的阅读位置。短暂断线时，工作台最多重试 4 次补收任务输出，不会重新提交任务。若本机服务断开，恢复服务后可点 **重连** 更新状态。刷新或关闭页面仍会中断任务。

**按 API 设置代理**　在「我的模型 → API」找到实际接收请求的服务商，打开「高级设置」。例如，通过 OpenRouter 调用 Claude，就配置 OpenRouter。启用并保存后，模型调用与账号模型查询都走该代理。代理故障时请求停止，不会自动直连。服务商通常看到代理出口 IP，仍可通过密钥识别账号。[代理范围、凭据与调用上限](docs/guide.md#每个-api-独立设置代理)

Windows x64 和 Mac 可直接安装缺少的命令行组件。Concentus 下载并校验指定版本的官方包，仅安装到当前用户的 `~/.concentus/clients`。Ollama 无需登录，Windows 下载约 1.81 GB。安装后启动本机服务，模型另行下载。

桌面侧栏使用独立的登录资料，连接页和任务页共用。网页回填只加入选中文字，保留 JSON 等格式。贴错任务原文或重复提交实时讨论中已有的观点时，界面会提醒你。

模型库默认每日同步。有评分时，智能榜按 Artificial Analysis 综合智能指数展示前 30 名。使用权限以实际连接为准。[模型库与智能榜](docs/guide.md#模型库与智能榜) · [接入账号](docs/guide.md#接入账号)

## 数据留在哪里

**发送前核对**　展开「接收范围」和「发送预览」，核对每个模型、API 会话账号代号、线路、资料及上文。连接改变后需重新确认。检测到凭据会暂停发送，网页手动交接也会检查复制内容。追问的脱敏副本仅从本次问题和资料重新规划。路径、时区或代理标识等提醒仍需你决定是否修改。

**追问谁**　并行对比默认让各模型沿用自己的回答。「只引用这份」保留接收人，只改变引用来源。「只追问该模型」切换到原模型单独回答。两者都要确认才发送。选择「共享所选回答」前，逐一核对接收人、上文和分配的资料。

**清理与同步**　用同一编号和时间核对清理对象、关联内容及处理结果。隐私检查中心区分授权与实际可同步的账号数，显示上次活动来源。客户端卡片只刷新该客户端。扫描中断时，旧结果会标明状态。

**更新与导出**　窗口里还有未提交内容时，下载完成会等待确认。可单独清除安装包。导出时可选「仅回答」或「完整记录（含上文）」。仅回答仍可能包含模型引用的原文。

**隐私检查中心**　「联网活动」按服务、用途和线路显示本次运行的计数，支持暂停可选后台同步。在途请求可能完成，手动操作、独立客户端和更新仍可联网。所有 20 个模型 API 均支持手动检测代理出口。GeoJS 会看到本次查询的出口 IP，分流或轮换代理的模型请求可能使用不同出口。

**本地存储**　输入前开启「临时任务」，本轮和追问不保存对话草稿、历史和断点。撤销会一并恢复临时状态。打开「设置 → 本地存储 → 本地隐私体检」，勾选要检查的记录，预览后再删除。手选导出文件仅检查。历史自动清理默认关闭，可选 7、30、90 或 365 天。检查可能误报或漏检，服务商和独立客户端可能另有留存。

| 项目 | 保存和共享方式 |
| --- | --- |
| 任务记录 | 历史、常用组合和项目笔记以明文保存在本机。最近记录和未完成断点各保留最多 20 条，受可用空间限制。删除原记录后，后续追问中的上下文副本需单独清理。 |
| 草稿 | 「设置 → 本机保存草稿」默认关闭。开启后，任务、追问和工作区的输入正文（含插入正文的文字）在本机明文保存最多 7 天。独立附件卡、网页资料卡、接收方和项目文件选择需重新添加。正文可附带曾有资料卡的提醒。桌面端待审修改需单独确认暂存，恢复后仍须确认写入。 |
| 项目快照 | 仅保存受影响的文件。快照和密钥存放在本机应用数据目录，同一系统账号可读取。每个项目最多保留近 30 天内的 20 批，可手动删除。请另行备份完整项目。 |
| 登录信息 | 连接设置中的 API Key 和代理凭据只保存在本机服务内存中。保存的代理地址、端口和用量上限会写入本机。浏览器管理网页登录状态。 |
| 附件和引用 | 附件标签只保留文件名。网页引用省去地址栏路径、查询参数、IP 和常见内网主机名。请自行检查文件名和选段里的个人信息。 |
| 云端调用 | 服务商会收到任务和相关上下文。协作、接力和追问可能把一个模型的输出交给另一个模型。发送前请检查文件、选段和参与者。 |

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

`npm start` 打开浏览器版。要使用原生侧栏浏览器，请按平台构建桌面版。

- [Windows 构建指南](docs/windows.md#building-on-windows) · `npm run desktop:windows`
- [macOS 构建指南](docs/macos.md#building-on-macos) · `npm run desktop:macos`

[架构与参考项目](docs/design.md) · [模型库维护](docs/maintenance.md) · [构建与发布](docs/releases.md) · [反馈问题](https://github.com/Riro-deddo/Concentus/issues)

## 署名与许可

- [Riro-deddo](https://github.com/Riro-deddo) 开发了多模型协作、项目记忆和客户端更新功能。

- [RS0077](https://github.com/RS0077) 改进了[网页回复回填](https://github.com/Riro-deddo/Concentus/pull/1)，并加入了[连续追问](https://github.com/Riro-deddo/Concentus/pull/2)和[桌面侧栏浏览器](https://github.com/Riro-deddo/Concentus/pull/3)。

Copyright © 2026 [Riro-deddo](https://github.com/Riro-deddo)

本项目采用 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)，包含针对特定主体的使用限制。详见[许可原文](LICENSE)及[第三方声明](THIRD_PARTY_NOTICES.md)。

---

<a id="english"></a>

# Concentus

**One local workspace for multiple AI models.** Compare independent answers, let a team discuss a proposal, or hand unfinished work to the next model.

**[Open Concentus on the web · No install](https://riro-deddo.github.io/Concentus/)**

Start in **Auto**. Sign in to OpenRouter, choose models and confirm once per task. Concentus sends prompts and collects replies automatically. Reloading the page requires fresh OpenRouter authorization.

For DeepSeek, Doubao or Kimi, open **Connect models** and use the [personal gateway](gateway/README.md#personal-gateway) guide to connect their separately billed APIs. You can also use a compatible gateway or choose the manual website option to paste replies yourself.

Developed by [Riro-deddo](https://github.com/Riro-deddo) and [RS0077](https://github.com/RS0077) · [Chinese](#chinese) · [User guide](docs/guide.en.md) · [Release notes](https://github.com/Riro-deddo/Concentus/releases/latest)

**v0.33.17 · Web APIs and multi-model collaboration**

- **Have models review each other.** Choose two models in **Compare** for independent answers. Switch to **Team** for a round of peer review followed by a synthesis from the reviewer. **Auto** and **Relay** are available too.
- **Review the plan before sending.** Check recipients, attachment text, shared notes and the maximum call count. You can cap total API output. Input may also be billed. Team and Relay can share earlier replies or excerpts with later participants.
- **Choose what to keep.** On your own device you can [remember an eligible gateway for 30 days](docs/guide.en.md#pages). Reloading reconnects without sending a task. Disconnect to forget it. A separate passphrase protects saved presets and history. Use the desktop app for proxy controls, privacy checks, local clients and project workspaces.

[Release notes](docs/releases/v0.33.17.md#english) · [Previous release](docs/releases/v0.33.16.md#english) · [Evaluation](docs/quality.md)

![Concentus task editor with model selection, lead and reviewer roles, discussion options and a call budget](docs/workbench-en.png)

## Download and try it

| Platform | Download | First launch |
| --- | --- | --- |
| Windows 10 / 11 x64 | [Installer](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Setup-x64.exe) · [Portable ZIP](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Windows-x64.zip) | Launch from Start, or extract the entire ZIP and open `Concentus.exe` |
| macOS 14+ | [Universal DMG](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-macOS.dmg) | Drag the app to Applications. The same download runs on Apple silicon and Intel |
| Hosted web app | [Open now](https://riro-deddo.github.io/Concentus/) | Connect an API or use website steps manually. No Node.js installation needed. |
| Local browser app | [Versioned ZIP](https://github.com/Riro-deddo/Concentus/releases/latest) | Install Node.js 22.12+, extract the archive and run `node server/index.mjs --open` |

The sections below cover the desktop and local browser apps. For the hosted version, see the [web guide](docs/guide.en.md#pages).

Desktop apps include Node.js. Windows binaries are unsigned. The Mac app has an ad hoc signature and has not been notarized. Check the [SHA-256 file](https://github.com/Riro-deddo/Concentus/releases/latest/download/SHA256SUMS.txt) for your release. Version 0.23.0 and later support in-app updates from Settings.

Choose **My models → Offline demo → Start demo** to explore with sample data. No account or model calls are needed. For a real task, choose a connected model, write a prompt and check the participants and estimated call count before sending.

## Switching between tasks

Keep the window open while work is queued. Cancel a queued task or stop an active one individually. Reloading or quitting never resends requests automatically. Review saved checkpoints in History before resuming. Temporary tasks stay out of History. A request already sent may still incur charges.

## Five ways to run a task

Imagine building a signup page for a weekend book club.

| Mode | Try it for | How it works |
| --- | --- | --- |
| Auto | Invitations or complex signup decisions | Review the proposed participants and call cap before sending |
| Single | A short event description | One model answers the request |
| Compare | Alternative headlines | Each model answers independently. Inspect the results side by side |
| Team | A review of the copy, signup flow and accessibility | Members draft independently before discussion. The chosen reviewer checks the result |
| Relay | A long event handbook | Near the output budget, the next model receives the draft and remaining work. A finished answer ends the relay |

Auto uses task complexity to size the team. It chooses from your candidates using the task category, local check results, completed calls and response time. With little history, an explicit small parameter count is one signal. Ties retain shortlist order. Named attachment recipients keep their place. Direct tasks normally take one call, teams of two take 3–5 and teams of three take 4–7. Team mode can choose the lead from past assignment success. You can still set the lead and reviewer yourself.

Local checks cover JSON syntax, single-line output, length and simple arithmetic equalities where the requirement is clear. If a direct task has an eligible alternate, the confirmation shows its name and call limit. You can switch off review. A failed check can trigger at most one extra call with just the question and correction instructions. Attachments, prior turns, manual web tasks and explicit task limits disable the extra call.

The log preserves the candidate order used at the time and identifies required file recipients. Relay entries distinguish voluntary handoffs from output cutoffs. Local blocks add no attempts. Markdown exports include the explanations. Older entries without dispatch evidence are marked unconfirmed.

View or clear up to 256 model and category records in **Settings → Local storage → Model performance**. These local aggregates contain no questions or answers. Passing a format or arithmetic check does not establish factual accuracy.

**Team** supports delegation, rounds, live discussion and blind review. Except in delegation, new discussions wait for all initial drafts before sharing current proposals. Live checks can explore a counterexample or an unresolved minority view. Review can begin early when participants add nothing new. Relay budgets count output tokens per step and cannot measure remaining account credit.

**Review evidence** connects disputes, open questions and revisions to the transcript. Independent draft counts and matched attachment texts are separate. Identical texts count once. A quotation match cannot establish factual accuracy or independent sourcing. Use `npm run quality` to [replay offline fixtures](docs/quality.md) without accounts or model credits.

- **Follow up** below a result. Keep the same models or switch providers. Choose which comparison answers to include. Teams and relays use the final response by default. Long conversations may be shortened.
- **Resume** from the home screen or History. Check saved results, remaining models and the call limit. An interrupted response needs a new request.
- **Save a preset** to reuse the same lineup, roles and mode for another problem.

## Where answers differ

On the same inventory question, Qwen counted **81 cups** and Codex counted **87**. Their calculations show where they differed. Qwen subtracted three returned cups that could be resold. Codex added them back to stock.

![Chinese example. Qwen and Codex calculate the effect of the same return](docs/answer-compare.png)

After a Compare or Team task, choose **Show changes** and pick two answers or initial proposals. Use the up and down arrows to step through changes, or select **Numbers only** to filter passages. **Full text** restores the surrounding context and **Originals** preserves Markdown and whitespace. Comparison runs locally without model calls.

## Keep a website beside your work

Open the browser at the top right of the desktop app or click **+** in the tab strip. Enter a URL or the address of a running development server such as `localhost:5173`. Drag the divider to resize the panel. Hiding it keeps your tabs open.

![Chinese interface. The new tab with search, Side chat, Workspace and Open file](docs/browser-home.png)

- **Side chat** returns to your task or follow-up draft. Choose **… → Search tasks** to find a past conversation.
- **Workspace** opens your project. Search by file name or relative path in a new tab. Choosing a result focuses its preview button without selecting the file or sending it to a model. Turn on **Project only** to exclude web results. Search shows match counts and index coverage. Open the full list in Workspace when more matches are available.
- **Open file** previews UTF-8 text or a PNG, JPEG or WebP image locally. Press `Esc` to return. [New tab guide](docs/guide.en.md#new-browser-tab)

![Windows example in Chinese. Selected text from a book club website appears in the quotation editor beside the page](docs/browser-preview.png)

1. Select text on the right and choose **Quote selection**. Review the text and any source shown. Add a comment such as “Rewrite this invitation for first-time visitors.”
2. Choose **Add to draft** to append it to a task, follow-up or workspace prompt. Edit it before sending.
3. In **Workspace**, open a project and choose which files to share. Review the proposed changes before applying them. Project notes stay separate by folder. Select **Share project memory for this task** to include them in a single run.

With focus in the browser, use `Ctrl` on Windows or `⌘` on Mac with `L`, `T`, `W` and `R` to focus search or the address bar, open a tab, close a tab and reload a page. See the [Windows](docs/windows.md) and [Mac](docs/macos.md) guides for details.

## Connect your accounts

| Connection | What to use |
| --- | --- |
| [Local clients](docs/guide.en.md#local-clients) | Concentus detects Codex, Antigravity, Claude Code, Gemini CLI, Qwen Code and Ollama. Choose **Use** for a connected client |
| Web apps | Use DeepSeek, Doubao or Kimi alone, or pick two or three for a comparison or ordered relay. Sign in and send prompts manually on each site. Select the matching step to paste and review the reply before submitting |
| API | A provider or OpenRouter API key for automatic calls. Chat subscriptions and API usage may be billed separately |
| Accounts | A local Open WebUI account or Huawei Cloud Pangu IAM. Enter other website passwords only on the provider’s site |

**Switching tasks in the browser**　With the sidebar hidden, select the task count at the top to see **Needs input** first. Returning to a conversation restores your reading position. After a brief interruption, Concentus retries reading missing output up to four times without resubmitting the task. Choose **Reconnect** to refresh the status once the local service is back. Reloading or closing the page still interrupts tasks.

**Per-API proxies**　Open **My models → API → Advanced settings** for the service handling the request. For example, if you use Claude through OpenRouter, configure OpenRouter. A saved proxy handles model calls and account model lists. If the proxy fails, Concentus stops the request without trying a direct connection. Providers usually see the proxy’s exit IP and can still identify your account. [Scope, credentials and limits](docs/guide.en.md#per-api-proxies)

On Windows x64 and Mac, you can install missing command-line tools directly. Concentus downloads and verifies a pinned official package and installs it under `~/.concentus/clients` for your user account only. Ollama needs no sign-in. The Windows download is about 1.81 GB and starts a local service after installation. Download models separately.

The desktop browser has its own sign-in profile. Connections and task handoffs use the same profile. Web replies receive only the selected text to preserve formats such as JSON. The app warns when you paste the task itself or repeat a published contribution in a budgeted live discussion.

The model library refreshes daily by default. When scores are available, the leaderboard shows the top 30 by Artificial Analysis Intelligence Index. Access depends on your connection. See [Connect models](docs/guide.en.md#connect-models).

## Where data goes

**Review before sending**　Open **Recipients** and **Send preview** to check models, API session labels, routes, materials and prior context. A connection change requires fresh approval. Detected credentials pause delivery. Website handoffs include a check of the text to be copied. A redacted follow-up starts from the current question and materials. You decide whether to edit warnings such as paths, time zones and proxy identifiers.

**Who receives a follow-up**　In Compare, each model starts with its own answer. **Quote only this answer** changes the source and keeps the recipients. **Ask only this model** selects the original model alone. Both wait for confirmation. Check each recipient’s history and assigned materials before choosing **Share selected answers**.

**Cleanup and sync**　Check record numbers, timestamps and linked items before removal, then review the result. Privacy center separates permission from eligible account counts and shows what triggered the last activity. Refreshing a client card targets that client alone. A failed scan leaves the previous results marked as stale.

**Updates and exports**　Updates wait for confirmation when work is still open. You can remove the download separately. Choose **Answers only** or **Full record with history**. An answer can itself quote earlier text.

**Privacy center**　**Network activity** groups session counts by service, purpose and route. Pause optional background sync even during a task. In-flight operations can finish. Manual requests, separate apps and updates can still connect. All 20 model APIs support manual proxy checks. GeoJS sees the lookup’s exit IP. Split or rotating routes can use a different exit for model calls.

**Local storage**　Turn on **Temporary task** before typing to skip local drafts, history and checkpoints for the chat and its follow-ups. Undo restores temporary mode. In **Settings → Local storage → Local privacy review**, select records to check and preview deletion. Selected export files are read-only. History expiry is off by default with options for 7, 30, 90 or 365 days. Checks can miss secrets or flag examples. Providers and separate clients may retain data.

Workspace snapshots contain only the affected files. Snapshots and the key are in local app data, accessible to the same OS account. Each project retains up to 20 batches for 30 days. You can delete them manually. Keep a separate full project backup.

- History, presets and project notes are stored locally in plain text. History holds up to 20 recent entries plus 20 open checkpoints, subject to available storage. A follow-up contains a copy of previous turns. Delete related entries separately if you want to remove those copies.
- **Settings → Save drafts on this device** is off by default. If enabled, task, follow-up and workspace text stays on this device in plain text for up to seven days, including anything inserted into the prompt. Separate attachment and web excerpt cards, their recipients and project file selections must be added again. A saved prompt can keep a reminder that cards were present. Saving a pending desktop review requires separate consent. Applying it still requires confirmation.
- The local service keeps configured API keys and proxy credentials in memory only. Saved proxy addresses, ports and limits stay on this device. Your browser manages website sessions.
- Attachment labels keep just the file name. Web quotes omit the address bar path, query, IP addresses and common intranet names from the source label. Check the file name and selected text for personal details.
- Cloud models receive the task and relevant context. Teams, relays and follow-ups may share one model’s output with another. Review the files, excerpts and recipients before sending.

## Build from source

Use Node.js 22.12 or later.

```sh
git clone https://github.com/Riro-deddo/Concentus.git
cd Concentus
npm ci
npm run build
npm test
npm start
```

`npm start` opens the browser edition. For the native side browser, run `npm run desktop:windows` on Windows or `npm run desktop:macos` on a Mac. Check the [Windows build requirements](docs/windows.md#building-on-windows) and [macOS build requirements](docs/macos.md#building-on-macos).

[Design and references](docs/design.md) · [Catalog maintenance](docs/maintenance.md) · [Releases](docs/releases.md) · [Report an issue](https://github.com/Riro-deddo/Concentus/issues)

## Credits and license

- [Riro-deddo](https://github.com/Riro-deddo) built multi-model collaboration, project memory and in-app updates.
- [RS0077](https://github.com/RS0077) improved [web reply handling](https://github.com/Riro-deddo/Concentus/pull/1) and added [follow-up conversations](https://github.com/Riro-deddo/Concentus/pull/2) and the [desktop side browser](https://github.com/Riro-deddo/Concentus/pull/3).

Copyright © 2026 [Riro-deddo](https://github.com/Riro-deddo)

Source is available under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE), which restricts use by certain parties. See the [license terms](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
