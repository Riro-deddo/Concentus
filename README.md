# <img src="public/mark.svg" width="36" height="36" align="middle" alt=""> Concentus · 和声

**在本机连接多个 AI 模型，比较回答、分工讨论，或让下一个模型接着写。**<br>
Connect multiple AI models on your computer. Compare answers, discuss a plan as a team, or hand unfinished work to the next model.

共同开发 / Built by [Riro-deddo](https://github.com/Riro-deddo) & [RS0077](https://github.com/RS0077)

[下载 / Download](#download) · [中文手册](docs/guide.md) · [User guide](docs/guide.en.md) · [English only](README.en.md) · [发行说明 / Releases](https://github.com/Riro-deddo/Concentus/releases/latest)

> **v0.33.12 · 追问对象、清理明细与同步范围 / Recipients, cleanup details and sync scope**<br>
> 追问时可只联系一个模型。清理前逐条核对，刷新时看清有多少账号可以同步。工作区在首次调用前检查各连接的预算。<br>
> Choose one model for a follow-up, check which records will be removed and see how many accounts can sync. Workspace checks each connection’s budget before the first call.<br>
> [更新说明 / Release notes](docs/releases/v0.33.12.md) · [v0.33.11](docs/releases/v0.33.11.md) · [质量评测 / Evaluation](docs/quality.md)

![和声工作台，可选择模型、分工与调用预算 / Concentus task editor with model selection, roles and a call budget](docs/workbench.png)

[查看英文界面 / View the English interface](docs/workbench-en.png)

<a id="download"></a>

## 下载与试用 · Download and try it

| 平台 / Platform | 下载 / Download | 首次启动 / First launch |
| --- | --- | --- |
| Windows 10 / 11 x64 | [安装版 / Installer](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Setup-x64.exe)<br>[免安装版 / Portable ZIP](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Windows-x64.zip) | 从开始菜单启动，或完整解压 ZIP 后运行 `Concentus.exe`。<br>Launch from Start, or extract the entire ZIP and open `Concentus.exe`. |
| macOS 14+ | [通用版 / Universal DMG](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-macOS.dmg) | 将应用拖入「应用程序」。Apple 芯片和 Intel 共用一个安装包。<br>Drag the app to Applications. The same download runs on Apple silicon and Intel. |
| 浏览器 / Browser | [版本压缩包 / Versioned ZIP](https://github.com/Riro-deddo/Concentus/releases/latest) | 安装 Node.js 22.12+，解压后运行下方命令。<br>Install Node.js 22.12+, extract the versioned ZIP and run the command below. |

```sh
node server/index.mjs --open
```

桌面版自带 Node.js。从 v0.23.0 起，可在「设置」中检查更新。Windows 版尚未签名，macOS 版使用临时签名，未经 Apple 公证。下载后请核对 [SHA-256 校验值](https://github.com/Riro-deddo/Concentus/releases/latest/download/SHA256SUMS.txt)。

Desktop apps include Node.js. From v0.23.0 onward, check for updates in **Settings**. Windows builds are unsigned. The Mac app is ad hoc signed and has not been notarized by Apple. Verify your download against the [SHA-256 checksums](https://github.com/Riro-deddo/Concentus/releases/latest/download/SHA256SUMS.txt).

**先试用，无需账号。** 点 **我的模型 → 离线演练 → 开始演练**。演练使用内置示例，不会调用模型。<br>
**Try it without an account.** Choose **My models → Offline demo → Start demo**. The demo uses built-in examples and makes no model calls.

**开始真实任务。** 在「我的模型」选用已连接的模型。新建任务，点「＋」添加文件或引用。确认发送前，核对参与模型、共享内容和预计调用次数。<br>
**Run a real task.** Choose a connected model in **My models**. Open **New task** and use **+** to add files or excerpts. Check the models, shared content and estimated call count before confirming.

## 同一个问题，五种做法 · Five ways to run a task

假设你要为周末读书会做一个报名页。<br>
Imagine building a signup page for a weekend book club.

| 模式 / Mode | 示例 / Example |
| --- | --- |
| **自动**<br>Auto | 写邀请时只用一个模型，比较报名方案时再请第二个模型核对。<br>Use one model for the invitation. Bring in a second perspective to compare signup options. |
| **单模型**<br>Single | 让一个模型写一段 80 字的活动介绍。<br>Ask one model to write a short event description. |
| **并行对比**<br>Compare | 让各模型独立拟标题，并排比较风格和措辞。<br>Have each model suggest a headline independently, then compare them side by side. |
| **并行协作**<br>Team | 各自检查报名流程，再讨论无障碍问题，最后由指定模型检验。<br>Review the signup flow independently, discuss accessibility gaps and have a designated model check the result. |
| **模型接力**<br>Relay | 编写活动手册时，若当前模型接近本棒的输出上限仍未写完，下一棒接收草稿和待办。写完就停止。<br>When a model nears its output limit with the handbook unfinished, the next model receives the draft and remaining tasks. The relay stops when the work is complete. |

### 两份回答差在哪 · Where answers differ

同一道库存题，千问算出还剩 **81 个**杯子，Codex 算出 **87 个**。对照算式就能看出，退回的杯子里有 3 个还能卖，千问把它们从库存里减掉了，Codex 则加回了库存。<br>
On the same inventory question, Qwen counted **81 cups** and Codex counted **87**. Their calculations show where they differed. Qwen subtracted three returned cups that could be resold. Codex added them back to stock.

![千问和 Codex 对同一笔退货的计算过程 / Qwen and Codex calculate the effect of the same return](docs/answer-compare.png)

「并行对比」或「并行协作」结束后，点 **查看差异**，任选两份回答或首轮提案。用上下箭头逐处核对，或点 **只看数字变化** 筛选段落。切换到 **全部内容** 查看上下文，**原文** 保留 Markdown 和空白。对比在本机完成，不调用模型。<br>
After a Compare or Team task, choose **Show changes** and pick two answers or initial proposals. Use the up and down arrows to step through changes, or select **Numbers only** to filter passages. **Full text** restores the surrounding context and **Originals** preserves Markdown and whitespace. Comparison runs locally without model calls.

### 自动模式怎么选 · How Auto chooses

「自动」先按问题难度确定人数，再从已选模型中参考任务类型、本机校验记录、成功次数和响应速度选择答题者与检验者。记录不足时，明确的小参数量标记只是一项参考，同分时保留候选顺序。指定的附件接收人会保留。直接任务通常调用 1 次，两人协作通常 3 至 5 次，三人协作通常 4 至 7 次。并行协作可根据以往分工是否有效自动选主模型，也可手动指定。

只对能明确判断的要求检查 JSON 语法、单行、长度和简单四则等式。若直接任务有合适的备选，发送前会列出模型名和最多调用次数。可取消复核。开启后，校验失败最多再调用一次，只发原题和纠错提示。含附件、历史问答、手动网页步骤或已设置任务预算的任务不会追加调用。

执行记录保留当时的候选排序和附件指定关系。接力会区分主动交接与输出截断。被本地校验拦截的步骤不增加调用次数。导出 Markdown 也会包含说明。旧记录缺少的发送信息会标为未确认。

在「设置 → 本地存储 → 模型能力档案」查看或清空统计。档案只保留本机汇总，最多 256 条模型与类别记录，不保存题目和回答。通过格式或算式校验不能证明事实正确。

Auto uses task complexity to size the team. It chooses from your candidates using the task category, local check results, completed calls and response time. With little history, an explicit small parameter count is one signal. Ties retain shortlist order. Named attachment recipients keep their place. Direct tasks normally take one call, teams of two take 3–5 and teams of three take 4–7. Team mode can choose the lead from past assignment success. You can still set the lead and reviewer yourself.

Local checks cover JSON syntax, single-line output, length and simple arithmetic equalities where the requirement is clear. If a direct task has an eligible alternate, the confirmation shows its name and call limit. You can switch off review. A failed check can trigger at most one extra call with just the question and correction instructions. Attachments, prior turns, manual web tasks and explicit task limits disable the extra call.

The log preserves the candidate order used at the time and identifies required file recipients. Relay entries distinguish voluntary handoffs from output cutoffs. Local blocks add no attempts. Markdown exports include the explanations. Older entries without dispatch evidence are marked unconfirmed.

View or clear up to 256 model and category records in **Settings → Local storage → Model performance**. These local aggregates contain no questions or answers. Passing a format or arithmetic check does not establish factual accuracy.

### 为什么改了答案 · Why the answer changed

新建逐轮讨论、实时讨论或匿名互评时，所有首答结束后才共享本轮观点。出现分歧或一致意见缺少依据时，实时讨论可安排反例检查。没有新内容时可提前检验。「仅分工」仍按主模型的安排执行。接力按每棒输出 Token 设置预算，无法读取账号剩余额度。

New rounds, live discussions and blind reviews wait for independent drafts before sharing current proposals. Live discussion can test a counterexample when answers conflict or appear to agree without support. Review can start early when there is nothing new. Delegation still uses lead assignments. Relay uses per-step output tokens and cannot see remaining account credit.

展开「协作依据」可查阅引用、分歧、待核实项和逐轮修订。两份首答引用同一份材料，只算一份匹配资料。匹配说明原文在哪里，来源独立性和事实准确性仍需人工判断。用 `npm run quality` [离线回放](docs/quality.md)，无需账号或模型额度。

Expand **Review evidence** to inspect quotations, disputes, open questions and revisions by round. Two drafts citing the same material count as one matched text. A match locates the passage. It cannot establish source independence or accuracy. Run `npm run quality` for an [offline replay](docs/quality.md) without accounts or model credits.

- **继续追问 / Follow up**<br>
  可更换模型。并行对比可勾选要引用的回答，协作和接力默认引用最终答复。长对话可能节选。<br>
  Switch models and choose which comparison answers to include. Teams and relays use the final answer by default. Long conversations may be shortened.
- **任务留言板 / Task boards**<br>
  所有模式都能记私密笔记。选择要分享的内容和成员，另行确认预算后再让模型讨论。[使用手册](docs/guide.md#任务留言板)<br>
  Keep private notes in any mode. Select what to share and with whom, then approve a separate budget for discussion. [User guide](docs/guide.en.md#task-boards)
- **从断点继续 / Resume**<br>
  意外退出后，在首页或历史记录核对已完成步骤、剩余模型和调用上限。中断的回答需要重新请求。<br>
  After an interruption, check completed steps, remaining models and call limits on the home screen or in History. An unfinished reply needs a new request.
- **常用组合 / Presets**<br>
  保存模型搭配、角色和执行方式，下次载入后就能处理新问题。<br>
  Save a lineup, roles and mode to reuse on a new task.

## 一边看网页，一边改项目 · Work alongside a web page

点桌面端右上角的浏览器图标，或点标签栏的 **＋**。在搜索框输入网址或本机开发地址，例如 `localhost:5173`。拖动分隔线调整宽度，收起侧栏会保留标签页。<br>
Open the browser at the top right of the desktop app or click **+** in the tab strip. Enter a URL or the address of a running development server such as `localhost:5173`. Drag the divider to resize the panel. Hiding it keeps your tabs open.

![新标签页的搜索框和三个入口 / The new tab with search, Side chat, Workspace and Open file](docs/browser-home.png)

- **侧边聊天 / Side chat**<br>
  回到当前任务或追问草稿。要找以前的对话，点 **… → 搜索任务**。<br>
  Return to your task or follow-up draft. Choose **… → Search tasks** to find a past conversation.
- **工作区 / Workspace**<br>
  打开项目后，在新标签页输入文件名或相对路径。选中结果会定位到文件的预览按钮，文件不会自动勾选或发给模型。<br>
  Open a project, then search by file name or relative path in a new tab. Choosing a result focuses its preview button without selecting the file or sending it to a model.<br>
  打开「仅搜项目」可排除网页结果。搜索会显示匹配数和已收录范围，结果较多时可在工作区查看全部匹配。<br>
  Turn on **Project only** to exclude web results. Search shows match counts and index coverage. Open the full list in Workspace when more matches are available.
- **打开文件 / Open file**<br>
  在本机预览 UTF-8 文本或 PNG、JPEG、WebP 图片，按 `Esc` 返回。[新标签页使用说明](docs/guide.md#浏览器新标签页)<br>
  Preview UTF-8 text or a PNG, JPEG or WebP image locally. Press `Esc` to return. [New tab guide](docs/guide.en.md#new-browser-tab)

![从网页选取读书会文案并核对引用 / Review selected text from a book club website in the desktop browser](docs/browser-preview.png)

1. 在右侧选中网页正文，点 **引用**。核对选段和显示的来源，加一句「请把邀请改得更适合第一次来的读者」。<br>
   Select text and choose **Quote selection**. Check the excerpt and any source shown. Add a comment such as “Rewrite this invitation for first-time visitors.”
2. 点 **加入草稿**，把选段和批注放进新任务、追问或工作区。发送前可以继续编辑。<br>
   Choose **Add to draft** to insert the excerpt and comment into a new task, follow-up or workspace prompt. Edit before sending.
3. 在 **工作区** 打开项目，查看文件推荐理由并选择共享范围。审阅差异后再决定是否应用修改。项目记忆按文件夹分开保存，只有勾选 **本次共享项目记忆** 才会随该次任务发送。<br>
   Open a project in **Workspace**. Review file suggestions, choose what to share and inspect the changes before applying them. Project notes stay separate by folder. Select **Share project memory for this task** to include them in a single run.

浏览器获得焦点时，用 Windows 的 `Ctrl` 或 macOS 的 `⌘` 配合 `L`、`T`、`W`、`R`，分别定位搜索框或地址栏、新建标签、关闭标签和刷新网页。<br>
With the browser focused, use `Ctrl` on Windows or `⌘` on Mac with `L`, `T`, `W` and `R` to focus search or the address bar, open a tab, close a tab and reload a page.

## 连接已有账号 · Connect your accounts

| 接入方式 / Connection | 使用方法 / How it works |
| --- | --- |
| [本机客户端](docs/guide.md#本机客户端)<br>[Local clients](docs/guide.en.md#local-clients) | 自动检测 Codex、Antigravity、Claude Code、Gemini CLI、Qwen Code 和 Ollama。已连接的客户端点「选用」。<br>Concentus detects Codex, Antigravity, Claude Code, Gemini CLI, Qwen Code and Ollama. Select **Use** for a connected client. |
| 网页版 / Web | 在 DeepSeek、豆包或 Kimi 官网登录并手动发送任务。选中回答点「引用」或粘贴回对应步骤，核对后提交。<br>Sign in on DeepSeek, Doubao or Kimi and send the prompt manually. Quote or paste the answer into the matching step, then review and submit it. |
| API | 配置厂商或 OpenRouter 的 API Key 后可自动调用。聊天订阅和 API 额度可能分开计费。<br>Use a provider or OpenRouter API key for automatic calls. Chat subscriptions and API usage may be billed separately. |
| 账号登录 / Accounts | 支持本机 Open WebUI 和华为云盘古 IAM。其他网站的密码只在对应官网输入。<br>Sign in to local Open WebUI or Huawei Cloud Pangu IAM. Enter other website passwords only on the provider’s site. |

**按 API 设置代理**　在「我的模型 → API」找到实际接收请求的服务商，打开「高级设置」。例如，通过 OpenRouter 调用 Claude，就配置 OpenRouter。启用并保存后，模型调用与账号模型查询都走该代理。代理故障时请求停止，不会自动直连。服务商通常看到代理出口 IP，仍可通过密钥识别账号。[代理范围、凭据与调用上限](docs/guide.md#每个-api-独立设置代理)

**Per-API proxies**　Open **My models → API → Advanced settings** for the service handling the request. For example, if you use Claude through OpenRouter, configure OpenRouter. A saved proxy handles model calls and account model lists. If the proxy fails, Concentus stops the request without trying a direct connection. Providers usually see the proxy’s exit IP and can still identify your account. [Scope, credentials and limits](docs/guide.en.md#per-api-proxies)

Windows x64 和 Mac 可直接安装缺少的命令行组件。Concentus 下载并校验指定版本的官方包，仅安装到当前用户的 `~/.concentus/clients`。Ollama 无需登录，Windows 下载约 1.81 GB。安装后启动本机服务，模型另行下载。

On Windows x64 and Mac, Concentus can download and verify pinned official command-line packages. It installs them under `~/.concentus/clients` for your user account only. Ollama needs no sign-in. The Windows download is about 1.81 GB. Start the local service after installation and download models separately.

桌面侧栏使用独立的登录资料，连接页和任务页共用。网页回填只加入选中文字，保留 JSON 等格式。贴错任务原文或重复提交实时讨论中已有的观点时，界面会提醒你。

The desktop browser shares its own sign-in profile across connections and tasks. Web replies receive only the selected text, preserving formats such as JSON. The app warns if you paste the task itself or repeat a contribution in a live discussion.

模型库默认每日同步。有评分时，智能榜按 Artificial Analysis 综合智能指数展示前 30 名。使用权限以实际连接为准。[模型库与智能榜](docs/guide.md#模型库与智能榜) · [接入账号](docs/guide.md#接入账号)

The catalog refreshes daily by default. When scores are available, the leaderboard shows the top 30 by Artificial Analysis Intelligence Index. Access depends on your connection. [Connect models](docs/guide.en.md#connect-models)

## 数据留在哪里 · Where data goes

**发送前核对**　展开「接收范围」和「发送预览」，核对每个模型、API 会话账号代号、线路、资料及上文。连接改变后需重新确认。检测到凭据会暂停发送，网页手动交接也会检查复制内容。追问的脱敏副本仅从本次问题和资料重新规划。路径、时区或代理标识等提醒仍需你决定是否修改。

**追问谁**　并行对比默认让各模型沿用自己的回答。「只引用这份」保留接收人，只改变引用来源。「只追问该模型」切换到原模型单独回答。两者都要确认才发送。选择「共享所选回答」前，逐一核对接收人、上文和分配的资料。

**清理与同步**　用同一编号和时间核对清理对象、关联内容及处理结果。隐私检查中心区分授权与实际可同步的账号数，显示上次活动来源。客户端卡片只刷新该客户端。扫描中断时，旧结果会标明状态。

**更新与导出**　窗口里还有未提交内容时，下载完成会等待确认。可单独清除安装包。导出时可选「仅回答」或「完整记录（含上文）」。仅回答仍可能包含模型引用的原文。

**隐私检查中心**　「联网活动」按服务、用途和线路显示本次运行的计数，支持暂停可选后台同步。在途请求可能完成，手动操作、独立客户端和更新仍可联网。所有 20 个模型 API 均支持手动检测代理出口。GeoJS 会看到本次查询的出口 IP，分流或轮换代理的模型请求可能使用不同出口。

**本地存储**　输入前开启「临时任务」，本轮和追问不保存对话草稿、历史和断点。撤销会一并恢复临时状态。打开「设置 → 本地存储 → 本地隐私体检」，勾选要检查的记录，预览后再删除。手选导出文件仅检查。历史自动清理默认关闭，可选 7、30、90 或 365 天。检查可能误报或漏检，服务商和独立客户端可能另有留存。

**Review before sending**　Open **Recipients** and **Send preview** to check models, API session labels, routes, materials and prior context. A connection change requires fresh approval. Detected credentials pause delivery. Website handoffs include a check of the text to be copied. A redacted follow-up starts from the current question and materials. You decide whether to edit warnings such as paths, time zones and proxy identifiers.

**Who receives a follow-up**　In Compare, each model starts with its own answer. **Quote only this answer** changes the source and keeps the recipients. **Ask only this model** selects the original model alone. Both wait for confirmation. Check each recipient’s history and assigned materials before choosing **Share selected answers**.

**Cleanup and sync**　Check record numbers, timestamps and linked items before removal, then review the result. Privacy center separates permission from eligible account counts and shows what triggered the last activity. Refreshing a client card targets that client alone. A failed scan leaves the previous results marked as stale.

**Updates and exports**　Updates wait for confirmation when work is still open. You can remove the download separately. Choose **Answers only** or **Full record with history**. An answer can itself quote earlier text.

**Privacy center**　**Network activity** groups session counts by service, purpose and route. Pause optional background sync even during a task. In-flight operations can finish. Manual requests, separate apps and updates can still connect. All 20 model APIs support manual proxy checks. GeoJS sees the lookup’s exit IP. Split or rotating routes can use a different exit for model calls.

**Local storage**　Turn on **Temporary task** before typing to skip local drafts, history and checkpoints for the chat and its follow-ups. Undo restores temporary mode. In **Settings → Local storage → Local privacy review**, select records to check and preview deletion. Selected export files are read-only. History expiry is off by default with options for 7, 30, 90 or 365 days. Checks can miss secrets or flag examples. Providers and separate clients may retain data.

| 项目 / Data | 保存和共享方式 / Storage and sharing |
| --- | --- |
| 任务记录 / History | 历史、常用组合和项目笔记以明文保存在本机。最近记录和未完成断点各保留最多 20 条，受可用空间限制。删除原记录后，后续追问中的上下文副本需单独清理。<br>History, presets and project notes are stored locally in plain text. History holds up to 20 recent entries and 20 open checkpoints, subject to available space. Delete follow-ups separately to remove their copies of earlier context. |
| 草稿 / Drafts | 「设置 → 本机保存草稿」默认关闭。开启后，任务、追问和工作区输入连同文件选段和网页引用以明文保留 7 天。桌面端待审修改需单独确认暂存，恢复后仍须确认写入。<br>**Settings → Save drafts on this device** is off by default. When enabled, prompts and excerpts stay in plain text for seven days. Saving a pending review on desktop and applying it later each require confirmation. |
| 项目快照 / Snapshots | 仅保存受影响的文件。快照和密钥存放在本机应用数据目录，同一系统账号可读取。每个项目最多保留近 30 天内的 20 批，可手动删除。请另行备份完整项目。<br>Snapshots cover only affected files. The same OS account can access them and their key in local app data. Each project keeps up to 20 batches for 30 days. Delete them manually as needed and back up the full project separately. |
| 登录信息 / Credentials | 连接设置中的 API Key 和代理凭据只保存在本机服务内存中。保存的代理地址、端口和用量上限会写入本机。浏览器管理网页登录状态。<br>The local service keeps configured API keys and proxy credentials in memory only. Saved proxy addresses, ports and limits stay on this device. Your browser manages website sessions. |
| 附件和引用 / Attachments and quotes | 附件标签只保留文件名。网页引用省去地址栏路径、查询参数、IP 和常见内网主机名。请自行检查文件名和选段里的个人信息。<br>Attachment labels keep just the file name. Web quotes omit the address bar path, query, IP addresses and common intranet names from the source label. Check the file name and selected text for personal details. |
| 云端调用 / Cloud requests | 服务商会收到任务和相关上下文。协作、接力和追问可能把一个模型的输出交给另一个模型。发送前请检查文件、选段和参与者。<br>Providers receive the task and relevant context. Teams, relays and follow-ups may pass one model’s output to another. Review files, excerpts and participants before sending. |

## 源码运行与桌面构建 · Build from source

使用 Node.js 22.12 或更高版本。<br>
Use Node.js 22.12 or later.

```sh
git clone https://github.com/Riro-deddo/Concentus.git
cd Concentus
npm ci
npm run build
npm test
npm start
```

`npm start` 打开浏览器版。要使用原生侧栏浏览器，请按平台构建桌面版。<br>
`npm start` opens the browser edition. Build the desktop app for your platform to use the native side browser.

- [Windows 构建指南 / Windows build guide](docs/windows.md#building-on-windows) · `npm run desktop:windows`
- [macOS 构建指南 / macOS build guide](docs/macos.md#building-on-macos) · `npm run desktop:macos`

[架构与参考项目 / Design](docs/design.md) · [模型库维护 / Catalog maintenance](docs/maintenance.md) · [构建与发布 / Releases](docs/releases.md) · [反馈问题 / Issues](https://github.com/Riro-deddo/Concentus/issues)

## 署名与许可 · Credits and license

- [Riro-deddo](https://github.com/Riro-deddo) 开发了多模型协作、项目记忆和客户端更新功能。<br>
  Built multi-model collaboration, project memory and in-app updates.
- [RS0077](https://github.com/RS0077) 改进了[网页回复回填](https://github.com/Riro-deddo/Concentus/pull/1)，并加入了[连续追问](https://github.com/Riro-deddo/Concentus/pull/2)和[桌面侧栏浏览器](https://github.com/Riro-deddo/Concentus/pull/3)。<br>
  Improved [web reply handling](https://github.com/Riro-deddo/Concentus/pull/1) and added [follow-up conversations](https://github.com/Riro-deddo/Concentus/pull/2) and the [desktop side browser](https://github.com/Riro-deddo/Concentus/pull/3).

Copyright © 2026 [Riro-deddo](https://github.com/Riro-deddo)

本项目采用 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)，包含针对特定主体的使用限制。详见[许可原文](LICENSE)及[第三方声明](THIRD_PARTY_NOTICES.md)。

The [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) restricts use by certain parties. See the [license terms](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
