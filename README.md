# Concentus · 和声

**简体中文** · [English](README.en.md)

用已有账号把 AI 网页版、本机客户端、私有模型和国内外 API 放到同一个工作台。可以让多个模型围绕同一个问题提出方案、互相回应，再由指定模型检验汇总。长任务接近输出上限时，下一棒可以接着已有内容续写。

[下载 macOS 客户端](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-macOS.dmg) · [下载 Windows 客户端](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Setup-x64.exe) · [全部版本](https://github.com/Riro-deddo/Concentus/releases/latest) · [模型库与智能榜](#模型库与智能榜) · [接入账号](#接入账号) · [设计与同类项目](docs/design.md) · [许可](LICENSE)

![Concentus 工作台上方有四种模式，输入框下方可选主模型、检验模型、讨论方式和预算](docs/workbench.png)

界面截图使用示例数据。打开工作台后，模型、组合和历史以你本机的内容为准。

## macOS 客户端

**[下载 Mac 通用版（DMG）](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-macOS.dmg)**。支持运行 macOS 14 或更高版本的 Apple 芯片和 Intel Mac。客户端自带 Node.js，无需打开终端。

打开 `Concentus-macOS.dmg`，把 `Concentus.app` 拖入「应用程序」，再从「应用程序」打开。点击「我的模型」查看本机可用连接，或选择「离线演练」试用。

本版仅使用本地临时签名，尚无 Apple Developer ID 签名，也未经过 Apple 公证。macOS 的「门禁」可能阻止首次打开。请在 [Releases](https://github.com/Riro-deddo/Concentus/releases/latest) 核对 SHA-256，并参阅 [Apple 的安全提示](https://support.apple.com/zh-cn/102445)。[Mac 版说明与构建](docs/macos.md)

## Windows 客户端

适用于 Windows 10 / 11 x64。自带 Node.js，打开后是独立窗口，无需启动命令行。

- **[下载安装程序](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Setup-x64.exe)**。双击安装，从开始菜单打开 Concentus。也可以在安装时创建桌面快捷方式。
- **[下载免安装版](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Windows-x64.zip)**。完整解压后双击文件夹里的 `Concentus.exe`，请保留旁边的文件。

首次打开，点击「我的模型」查看本机可用模型，或选择「离线演练」试用。客户端需要 .NET Framework 4.8 和 [Microsoft WebView2](https://developer.microsoft.com/microsoft-edge/webview2/#download)。如果缺少 WebView2，会提示打开微软下载页。当前安装包和客户端未做代码签名，Windows 可能显示未知发布者提示。可在 [Releases](https://github.com/Riro-deddo/Concentus/releases/latest) 核对 SHA-256。

安装版和免安装版共用 `%LOCALAPPDATA%\Concentus\Data`，卸载会保留数据。浏览器版的历史、组合和偏好不会自动迁移。更新前请等待任务完成、退出客户端，再运行新安装程序。[桌面版说明与构建](docs/windows.md)

## 通过浏览器运行

1. 准备 [Node.js](https://nodejs.org/) 22.12 或更高版本，推荐使用 24 LTS。到 [Releases](https://github.com/Riro-deddo/Concentus/releases/latest) 下载 `Concentus-0.17.1.zip`，解压到本机。GitHub 自动生成的 Source code 压缩包需要自行构建。升级前请先停止旧版服务。
2. Windows 双击 `start.cmd`，macOS 或 Linux 在解压目录运行 `node server/index.mjs --open`。默认地址为 <http://127.0.0.1:43121>，保留终端窗口，按 Ctrl+C 停止。
3. 点侧栏「我的模型」打开模型连接页，直接选用可用的型号，或在「网页版」「API」「账号」「客户端」连接后点「选用」。也可以点「离线演练」，回到任务页点「开始演练」，用本地示例试跑，不调用模型。
4. 在「新建任务」的输入框上方选择模式，输入任务，或点回形针插入 UTF-8 文本。点输入框左下角的模型按钮选好参与者，用蓝色向上箭头预览调用次数与发送范围。桌面端 Enter 发送，Shift+Enter 换行，也可以用 Ctrl+Enter。真实调用需要确认。

选择「并行协作」可在输入框下方指定主模型、检验模型和讨论方式。选择「模型接力」可调整顺序和每棒预算。手机上点左上角图标展开侧栏，书签图标可保存组合。

## 切换语言

点击右上角的 **English** 或 **中文**，也可以在「设置 → 语言」里切换。首次打开会按浏览器的语言偏好选择简体中文或英文。手动选择保存在当前浏览器，刷新后仍然生效。

切换语言无需重新加载页面，草稿、组合、模型连接和正在进行的任务都会保留。主持、讨论和接力的系统指令沿用任务开始时的语言。模型会收到指示，优先使用你指定的语言答复，未指定时沿用原始任务的语言。原文、附件和模型回复不会自动翻译。导出时，标题和系统说明使用当前界面语言。

升级后请重启本地服务，旧服务可能仍然使用中文接力指令或依次调用模型。

## 常用组合和最近

**常用组合** 由你自己创建，首次打开没有预设。点侧栏「常用组合」右边的「＋」，给组合起个名字，选择执行模式，再搜索并勾选模型。新建时不预选模型，保存后不会发送任务。

- **并行协作** 至少选择两个模型，参与数量不设固定上限。第一个选中的模型默认主持讨论。可以改选主模型，指定检验模型和讨论方式。检验模型默认跟随主模型。
- **接力** 可调整多个模型的接手顺序，设置每棒的输出预算。
- **并行对比** 让多个模型分别回答。**单模型** 只需选一个型号。

![示例组合中有 9 个模型，整场预算为 14 次调用](docs/combination.png)

也可以点发送箭头旁或结果页的「保存为常用组合」，直接收藏当前搭配。旧版保存的工作流仍可使用。

- 提示词默认留空，只保存模型和设置。可自行填写，或点「使用当前提示词」带入这次任务的内容。若插入过文件，保存前请检查其中的附件正文。
- 点组合名载入，调整后可更新原组合或另存副本。点名称右边的「…」可以修改名称、模型、模式、角色、讨论方式和提示词，或删除组合。输入框保存的选模策略会在执行时重新匹配，结果页保存的是当次选定的型号。离线演练保存后仍以演练模式打开。

**最近** 从当前浏览器保留的历史里整理出最近用过的 10 种多模型搭配，重复使用的排在前面。只统计至少有一位参与模型完成工作的并行协作、并行对比和按 Token 预算接力，跳过离线演练。没有符合条件的记录时隐藏。

- 点搭配可恢复模型、顺序、主模型、检验模型、讨论方式或每棒 Token 预算。保留任务输入框里的文字，不带回旧提示词或回复，也不会自动发送。点书签可以加入常用组合。
- 点叉号从「最近」移除一个搭配，或点标题旁的「清空」移除全部。这些操作会保留历史记录和常用组合。下次执行后，相同搭配可以再次出现。

**历史记录** 按今天、昨天和更早分组。桌面端将鼠标移到记录上，点垃圾桶删除单条。移到分组标题上可清空全部。触屏上直接显示操作按钮。两种删除都需要确认。也可在「搜索任务」中按提示词、模型、分工和回答查找并删除记录。深色模式和使用指南在侧栏底部的「设置」中。

常用组合和历史记录分别以明文保存在当前浏览器中。保留同一个浏览器用户配置、本地地址和端口才能继续查看。清空历史也会清空「最近」，常用组合仍会保留。清除此站点的数据会移除两者。组合不保存账号凭据或执行结果，模型失去权限时请重新连接或更换。

## 选择工作方式

| 模式 | 用法 | 模型能看到什么 |
| --- | --- | --- |
| 单模型 | 选一个模型执行 | 原始任务 |
| 并行协作 | 至少选择两个模型，指定主模型、检验模型和讨论方式 | 实时讨论时可见开始回应前已完成的发言。逐轮讨论时可见前几轮发言。选「仅分工」时，各自的报告只交给检验模型 |
| 并行对比 | 每个模型独立回答，结果并排展示 | 相同的原始任务，彼此看不到回复 |
| 模型接力 | 点击接力顺序调整先后，按每棒输出预算续写，完成即停止 | 原始任务、累计正文和已交代的进度与待办 |

### 匿名互评

在「并行协作 → 讨论」选择 **匿名互评**，也可保存成常用组合。主模型先给出评判标准。各模型独立写出完整答案，工作台再用随机字母代号将其他人的答案交给每位作者评审。指定的检验模型对照原始任务，综合匿名答案和评语给出最终结果。你可以切换「独立答案」「匿名互评」「检验结果」查看每个阶段。

- 固定一轮，最多调用 `2 + 2 × 模型数` 次。两个模型最多 6 次。仅有一份有效答案时跳过互评，仍可检验。没有有效答案时停止。默认仍为实时讨论。
- 同一渠道的同一型号不能重复参加真实互评。不同渠道可能指向同一底层模型。代号隐藏模型标签，原文中的身份线索仍会保留。网页端每步请新建对话。本地历史与导出文件保留作者和代号的对应关系。

### 查看回答差异与原文

并行对比或协作结束后，点 **查看差异**，从成功返回的独立答案或初始提案中任选两份。红色删除线标出基准中的字词，绿色下划线标出新增内容。可交换方向。文字对比在浏览器本地进行，不消耗模型额度。过长或差异过大的回答可直接阅读原文。

完成的回复可以排版显示标题、表格、列表和代码块。点 **原文** 切回 Markdown 源码，点 **复制代码** 只复制该段代码。不会自动加载模型提供的外部图片。流式生成期间和过长、过复杂的内容保留原文显示。

### 模型怎么讨论

在「并行协作」下方选择讨论方式，也可以把设置存入「常用组合」。新建时默认选 **实时 · 2 次**，意思是每人最多回应两次。既有组合保留原来的逐轮讨论或仅分工设置。

- **实时讨论**。主模型为每人分配一个角度，自己也参与提案。默认每位参与者最多回应两次。两份不同的提案到齐后就能开始交流。每人最后一次回应会留到所有提案返回或标记缺席后，让模型有机会读完整场讨论。
- **逐轮讨论**。所有参与者交齐本轮发言或标记缺席后，再开始下一轮。同一轮里，大家读到的材料相同。
- **仅分工**。主模型分配子任务，各参与者完成自己的部分后直接交给检验模型。

实时讨论按发言完成顺序排列，显示发言人和回应对象。支持流式输出的渠道可在生成过程中看到公开正文。其他模型只会收到完整发言，长文可能只传递首尾节选。向上阅读时暂停自动跟随。结束后由指定模型检验汇总，点「全部发言」回看对话，也可以导出 Markdown。

新版服务支持 Ollama、OpenAI Responses、Anthropic Messages 和兼容 Chat Completions 的流式接口。具体显示取决于服务实际返回的内容。Codex 等命令行客户端在发言完成后整条显示。网页步骤仍需手动回填。如果确认页提示兼容模式，说明当前服务仍按旧版接口依次调用自动模型。停止旧服务并启动新版即可启用并发与流式显示。

### 实时讨论怎么收尾

- **只发布新观点**。模型有新证据、具体改进或反例时才发言，也可以选择同意或保留意见。工作台还会过滤重复文本。是否有实质新意仍需模型判断，措辞不同的重复观点可能保留。
- **共识**。每个参与者都明确同意同一版完整记录，才标记「全体已达成共识」。出现新观点后，旧表态失效。沉默、重复、失败、缺席或只读到节选都不能替代确认。没人继续补充时也会进入检验，并显示对应的结束原因。
- **调用预算**。在任务页或常用组合中填写整场最多调用几次。留空时上限为 `2 + 模型数 × (1 + 每人最多回应次数)`。主持开场和检验各占一次，每位模型有一次提案机会。比如选 9 个模型、预算填 14 次，提案之外还能发起 3 次回应，最后 1 次留给检验。设置更大的预算不会突破每人的回应上限。
- **用量**。表态、失败和手动回填也占用一次机会。预算限制调用次数，实际费用和 Token 数取决于渠道。执行前可以核对预计上限，执行中可以停止。主模型开场失败或无人提交有效提案时会提前停止。

团队规模与并发数分开计算。工作台会按本机可用处理器、空闲内存及各渠道返回的限流或超时信号自动调整同时执行的请求数。排队不会占用请求超时，失败的调用不会自动重试。实际可用规模仍受本机资源、请求大小和模型上下文限制。

![选择「仅分工」时的离线演练和模型交流记录](docs/team.png)

### 什么时候接力

每棒默认预算 4096 个输出 Token，可设为 256 至 32768。提示会要求模型在预计达到预算的 85% 且仍未完成时，先停在自然段末尾，留下进度和待办。支持限制的 API 和 Ollama 还会收到输出上限。若服务明确报告长度截断或上下文用尽，工作台会保留可用正文，交给下一棒继续。若第一棒完成，后备模型不会被调用。所有模型都未完成时会保留草稿并显示未完成。

这是单次输出预算，无法读取通用的账号剩余额度。Codex CLI 在一轮结束时报告输出数量，提前交接依靠模型遵守提示。其他客户端与网页版也可能超过预算或未给出交接标记。登录、余额、限流、拒绝和超时等错误不会触发自动换模型。工作台在本地拼接正文，过长的参考材料会节选首尾并提示。

可在「接力记录」查看交接原因、进度和服务提供的用量。两种协作记录都能在历史中回看，或随最终结果导出 Markdown。旧版分步改写记录仍能查看，重新编辑会切换为按预算接力。

![自动接力离线演练中的正文、进度和待办](docs/relay.png)

### 继续未完成的接力

任务中断或所有模型都用完时，打开「历史记录」中的任务，点 **继续接力**。核对正文末尾、待办、每棒预算和最多调用次数。可以按原顺序继续，也可以改选一个模型接手。点 **确认续写** 后才会调用，续写结果另存一条记录。已完成的步骤不会重跑，也不会计入新任务的用量。

- 每次完成交接后，工作台把已有正文和进度存入当前浏览器的本地历史。请使用同一浏览器和地址打开。刷新、手动停止或报错后，能恢复到上一次已保存的交接。正在生成的半段回复不会保存。
- 需要至少一段已交接的正文。历史按明文保存，受浏览器空间和 20 条记录上限影响。单次恢复的正文和交接信息合计上限为 2 MiB（以 JSON 编码计算）。重要草稿请及时导出。发送给下一棒的过长正文会节选首尾。

### 查看 Token 用量

输入框和确认页按 `o200k_base` 在本机估算原始任务，包括已插入的文件正文。不同模型分词方式会有差异。系统指令、模型间交流和回复不在估算内。

在结果页展开 **Token 用量**，可按渠道和模型查看已结束步骤的输入、输出和合计。括号中的 `2/3` 表示三个步骤里只有两个上报了该项，缺失值显示为破折号。没有任何上报时隐藏汇总。Markdown 导出包含同一份统计。用量统计不额外调用模型，无法推算账号剩余额度或账单金额。

## 模型库与智能榜

![在「我的模型」查看已确认可用的型号和调用渠道](docs/library.png)

点侧栏「我的模型」进入模型库。在「全部模型」按名称、厂商或 ID 搜索，或用「我的模型」查看已确认可用的型号。「智能榜」按综合智能指数列出前 30 款。没有评分时默认显示全部模型。「停用提醒」列出已下架或未来 30 天内到期的 OpenRouter 版本。模型从 OpenRouter 下架后，原厂直连可能仍然可用。

选择调用渠道，勾选一款开始单模型任务，或选多款并行协作或接力。已有登录的 Codex、Claude Code 等可以在对应模型行选用。也可以开启「统一用 OpenRouter」，配置 [OpenRouter 密钥](https://openrouter.ai/settings/keys) 调用多个厂商的模型。使用这条渠道时，任务会经 OpenRouter 转发，费用和数据处理规则由相应平台决定。

「厂商」列显示模型发布方的图标。比如通过 OpenRouter 调用 DeepSeek 时，左侧显示 DeepSeek，右侧「调用渠道」显示 OpenRouter。新增版本、免费版本和账号发现的模型会按发布方 ID 或模型系列自动匹配本地图标。暂时没有对应图标时显示名称缩写。图标仅供识别，发送前请核对调用渠道和模型 ID。

### 自动检测和「我的模型」

首次启动工作台会检测本机客户端。页面在前台时，约每 5 秒检查 Ollama 已下载的模型，约每 20 秒检测客户端安装和登录状态。切回窗口时立即复查。点「模型连接」右上角的 **刷新**，可以手动检测本机状态和已启用的账号清单。关闭所有页面后，本机检测暂停。

「我的模型」按 **调用渠道和完整模型 ID** 核对。同一型号在不同渠道的权限分别确认。

| 来源 | 收录依据 |
| --- | --- |
| Ollama | 本机服务列出的已下载模型，排除标记为云端的条目 |
| Codex | 已使用 ChatGPT 登录，且可见文本型号带有账号的标准访问标记。缺少标记、只有内置目录或使用 API Key 登录时不推断权限 |
| Antigravity | 已登录且 [账号模型清单](https://antigravity.google/docs/cli/reference/) 列出的型号 |
| Open WebUI、OpenRouter | 当前 Open WebUI 会话列出的模型，或 [OpenRouter 用户清单](https://openrouter.ai/openapi.json) 中经过账号偏好、隐私和访问规则过滤的文本型号 |
| 其他模型 API、盘古 | 当前连接中成功返回文本的型号或部署。换密钥、断开、会话过期或明确拒绝时移除对应记录 |

没有账号专属清单的服务，首次使用可从「全部模型」或任务页指定型号。只报告登录状态、无法核实模型权限的客户端仍可在「客户端」中选用。工作台不会发测试问题来验证权限。清单和调用记录可能滞后于服务商变更，实际授权、地区限制和余额以调用时为准。

### 每日更新

本地服务运行时，默认每 24 小时更新一次。启动时会补上过期的更新。点「同步设置」查看目录和评分各自的更新时间，或关闭自动更新、账号发现。点「立即更新」可手动检查。更新目录不调用模型，也不发送任务内容。

| 数据 | 来源与范围 |
| --- | --- |
| 默认模型库和评分 | 从 [OpenRouter 公开目录](https://openrouter.ai/docs/guides/overview/models) 获取文本模型、上下文长度、价格和下架日期。默认榜单只统计该目录中附带 [Artificial Analysis 智能指数](https://artificialanalysis.ai/leaderboards/models) 的模型，覆盖范围和排名可能与官网有差异。 |
| 更完整的官方评分 | 可选。在「同步设置」中填写自己的 [Artificial Analysis Data API Key](https://artificialanalysis.ai/data-api)，点「连接并同步」。密钥保留至本机服务停止。长期运行可在启动前设置环境变量 `CONCENTUS_AA_KEY`。只有评分、尚未匹配到调用渠道的模型需等待接入。 |
| 账号模型 | 默认在连接支持的 API 时查询，此后约每 6 小时复查，失败约 5 分钟后重试。手动刷新同一 API 至少间隔 30 秒。列表只保存在本机服务内存中。部分服务只提供公共目录，这些条目仅用于查找型号。 |
| 厂商图标 | 默认开启。公开模型目录出现本机尚无图标的厂商时，后台优先从官网取图，再尝试 OpenRouter 的发布方图标。无法确认来源时保留已有图标或显示缩写。 |

评分来自 **[Artificial Analysis](https://artificialanalysis.ai/)**。免费数据接口限个人或内部使用并需署名，分享或再分发前请核对[数据授权条款](https://artificialanalysis.ai/data-api/docs)。评测档位仅供参考，执行时沿用所选服务或客户端的推理设置。

内置清单和 [GitHub 备用目录](docs/maintenance.md) 均不含评分。公开目录暂时不可用时，工作台会尝试备用目录，尽量保留上次成功同步的数据。首次离线启动可用内置模型。目录、评分及同步选项保存在本机 `.concentus/catalog-v1.json`，请勿上传这个文件。启动前设置 `CONCENTUS_OFFLINE=1` 可禁用目录、图标和账号发现的联网请求。**该设置不阻止你执行云端任务。**

「同步设置 → 自动补全厂商图标」可以单独关闭。启用后，本地服务会按需访问 OpenRouter、Hugging Face 和厂商网站。只根据公开目录查询，不发送任务、账号信息或密钥。已内置的厂商不会重复下载。官网标识可能是网站图标。下载成功后，图标写入 `.concentus/publisher-icons-v1.json`，离线可用。30 天后重新检查，失败时保留旧图并按 1、2、4、7 天的间隔重试。详见[图标来源与缓存](docs/design.md#厂商图标)。

### 选模策略

在任务页打开模型选择器，点模型旁的设置按钮，设置「选模策略」并保存。每一步可以有不同的策略。点「开始执行」后，先核对实际渠道、模型 ID 和顺序，再确认发送。多个步骤选中同一模型时会分别调用。调用失败时工作台不会改用其他渠道重试。

| 策略 | 如何选择 |
| --- | --- |
| 固定版本（默认） | 保留指定渠道和模型 ID。若使用 `deepseek-flash` 等[官方别名](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)，厂商仍可更新它指向的版本。 |
| 跟随最新 | 保持同一渠道和系列，按发布日期寻找可识别的更新版本。信息不足时保留当前可用版本。 |
| 智能优选 | 在已配置或已连接的候选中选评分最高的模型，可能改变调用渠道。 |
| 性价比优先 | 在 OpenRouter 范围内，先限制每百万输入和每百万输出 token 的美元单价之和，再按评分选择，同分选低价。这个上限不代表整次任务的费用上限。 |
| 国内优先 | 只在已配置的国内直连 API 中按评分选择。没有符合条件的模型时提示调整配置。 |

## 接入账号

### 网页版

![在网页版连接页选择 DeepSeek、豆包或 Kimi](docs/web.png)

[DeepSeek](https://chat.deepseek.com/)、[豆包](https://www.doubao.com/chat/) 和 [Kimi](https://www.kimi.com/) 网页版无需 API Key，可用于单模型、并行协作、并行对比和模型接力，也可与 API 或命令行客户端混用。

1. 在「我的模型 → 网页版」点「打开官网」。请让工作台和官网使用同一个浏览器用户配置。官网会沿用有效的登录状态，需要登录时请直接在官网操作。
2. 回到工作台点「选用网页版」加入任务。开始执行后，在对应步骤点「复制任务并打开官网」，到官网粘贴、检查并发送。并行对比时，为每一步单独开一个新对话。
3. 把官网的答案粘贴回对应步骤，核对后点「提交回复」。若承担分工或交接，请保留完整回复格式。**提交后，工作台可能把提案、讨论发言、报告或未完成的正文转发给其他参与模型。**

等待回填没有五分钟限制。切换工作台页面会保留草稿，刷新或关闭工作台会清除未提交的内容。任务结束后，已提交的回复会随任务存入本机历史。

[Muse Wonder Full](https://dev.meta.ai/docs/muse-wonder) 仅限 Muse Code 的 Power Usage 或 Maximum Usage 订阅。选择手动回填，在客户端选中 Full，复制任务并把回答贴回工作台。普通 Wonder 可通过 Meta API 自动调用。

工作台不读取浏览器 Cookie，不检测网页登录状态，也不会在后台代发或抓取回复。请遵守 [DeepSeek](https://cdn.deepseek.com/policies/zh-CN/deepseek-terms-of-use.html)、[豆包](https://www.doubao.com/legal/terms) 和 [Kimi](https://www.kimi.com/user/agreement/modelUse?version=v2) 的用户协议。需要自动调用时，可在这三家网页卡片上申请 API Key 并配置密钥，或进入「API」。

### 模型 API

点「获取密钥」前往服务商官网，用自己的账号登录并创建 API Key。回到工作台点「配置密钥」，粘贴密钥并选择默认模型，或输入账号已开通的模型 ID。聊天会员和 API 额度可能分开计费，请勿把聊天网站密码填入密钥框。

| 服务商与接口文档 | 选择密钥和模型时要注意什么 |
| --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/zh-cn/) | 使用开放平台 API Key，检查余额 |
| [智谱 GLM](https://docs.bigmodel.cn/cn/guide/start/quick-start) | 使用模型标准 API 密钥 |
| [Kimi](https://platform.kimi.com/docs/get-api-key) | 使用 Kimi API 开放平台的密钥 |
| [通义千问](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope) | 使用阿里云百炼北京地域的按量付费密钥 |
| [豆包](https://api.volcengine.com/api-docs/view?action=ChatCompletions&serviceCode=ark&version=2024-01-01) | 使用火山方舟北京地域密钥，可填写模型 ID 或 `ep-` 接入点 ID |
| [硅基流动](https://docs.siliconflow.cn/docs/userguide/capabilities/text-generation) | 使用中国站密钥，保留模型标识里的发布者名称 |
| [腾讯混元](https://cloud.tencent.com/document/product/1823/131382) | 使用腾讯云 TokenHub 密钥 |
| [百度千帆](https://cloud.baidu.com/doc/qianfan-api/s/wmwbl48n4) | 为千帆 ModelBuilder 创建密钥并授权 V2 应用 |
| [MiniMax](https://platform.minimax.cn/docs/api-reference/text-openai-api) | 使用国内开放平台的按量付费密钥 |
| [阶跃星辰](https://platform.stepfun.com/docs/zh/guides/models/step-5) | 使用国内开放平台密钥，确认已开通 Step 5 |
| [百灵 Ling](https://developer.ant-ling.com/zh-CN/docs/api-reference/chat/openai) | 使用百灵平台 API 令牌，保留模型 ID 大小写 |
| [OpenAI](https://developers.openai.com/api/docs/models) | 使用项目密钥，工作台调用 Responses API 并传入 `store: false` |
| [Anthropic](https://platform.claude.com/docs/en/about-claude/models/overview) | 使用单工作区密钥，通过 Messages API 调用 |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/openai) | 使用 Google AI Studio 项目密钥 |
| [Meta Muse](https://dev.meta.ai/docs/protocols/chat-completions) | 使用 Meta Model API 密钥，可选 Wonder 和 Ember |
| [SubQ](https://docs.subq.ai/using-the-api/models/) | Savant 1.5 需提前体验权限 |
| [Mistral](https://docs.mistral.ai/resources/release-notes/2026-12-17-mistral-5-nano-and-flash-public-preview) | 在 Mistral Studio 确认 Flash 和 Nano 预览权限 |
| [Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html) | 使用 us-west-2 的 Bedrock API Key，Ergo 通过全球跨区域推理处理 |
| [Grok](https://docs.grok.com/developers/model-capabilities/legacy/chat-completions) | 使用 xAI 团队密钥 |
| [OpenRouter](https://openrouter.ai/docs/quickstart) | 仅使用 OpenRouter 密钥，模型 ID 需保留厂商前缀 |

「已配置」表示密钥已放入本机服务进程内存。首次执行任务成功后显示「已连接」。模型列表查询失败时保留密钥和上次结果，执行任务遇到 HTTP 401 时移除密钥。每家同时配置一组凭据，切换账号请先断开连接。

### 账号登录

- **华为云盘古**　适用于在西南-贵阳一（`cn-southwest-2`）已有[盘古 V1 文本对话部署](https://support.huaweicloud.com/api-pangulm/pangulm_05_0012.html)的用户。输入所属账号名、专用低权限 IAM 子用户名、部署 ID 和子用户密码。密码仅用于向[华为云 IAM](https://support.huaweicloud.com/api-pangulm/pangulm_05_0009.html)申请项目令牌。请勿使用主账号。登录成功代表通过 IAM 认证，部署权限在首次执行时验证。
- **本机 Open WebUI**　先确认 `http://127.0.0.1:3000` 是你信任的 [Open WebUI](https://docs.openwebui.com/reference/api/users/) 实例，且已启用邮箱密码登录和 Bearer 会话。输入该实例的邮箱和密码后可从账号可见的文本模型中选择。使用其他本机端口时，启动前设置 `CONCENTUS_WEBUI_PORT`，取值为 1 至 65535。实际推理可能由 Open WebUI 转发至云端。

两种登录都不保存密码，暂不支持要求额外验证的登录流程。会话令牌在本机内存中最多保留 15 分钟，到期需重新登录。断开连接会清除本机凭据，云端令牌有效期由服务商管理。

### 本机客户端

打开「我的模型 → 客户端」，按每一行右侧的按钮操作。

- **安装** 打开官方安装页。完成安装后切回工作台，它会重新检测客户端。如果安装程序修改了 PATH，可能需要重启工作台。
- **登录** 在 Windows 上打开官方客户端窗口，在 macOS 和 Linux 上使用启动和声的交互终端。完成授权后切回工作台会重新检测登录状态，也可以点「刷新」。没有可用交互终端时，点「登录指引」查看官方说明。
- **选用** 使用已连接的客户端，直接回到任务页。

有些客户端只能检测到程序已安装，无法确认授权。这时已登录的用户仍可点说明中的「选用」。Ollama 无需登录，启动本机服务并下载模型即可。

Concentus 复用命令行客户端的授权，不读取浏览器 Cookie。网页已登录不代表命令行也已登录。实际可用的模型和额度由账号、客户端配置和服务条款决定。下表列出各客户端的手动登录方式。

| 来源 | 本机准备 | 注意事项 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/cli/) | `codex login` | 选择使用 ChatGPT 登录。调用使用只读、临时会话，忽略用户自定义配置，默认模型由客户端决定 |
| [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/) | 运行最新版 `qwen` 再输入 `/auth` | 有 chat.qwen.ai Plus 或 Pro 订阅时可选 Qwen Account with Subscription，在官方浏览器页面授权。实际调用使用客户端当前配置。国内百炼密钥另见「API」 |
| [Antigravity CLI](https://antigravity.google/docs/cli/reference/) | `agy login` | Google 个人账号优先选此项。若有多个可用模型，请填写该客户端支持的 ID |
| [Gemini CLI](https://geminicli.com/docs/get-started/authentication/) | `gemini` | 面向仍受支持的企业授权等场景。个人账号请看 [Google 迁移公告](https://github.com/google-gemini/gemini-cli/discussions/28017) |
| [Claude Code](https://code.claude.com/docs/en/setup) | `claude auth login` | 直接启动本机官方 CLI，使用该客户端已有的授权 |
| [Ollama](https://ollama.com/download) | 启动服务，运行 `ollama list` | 从本机已下载的模型中选择。连接固定为 `127.0.0.1:11434`，过滤已标识的云端模型 |

Qwen Code 的订阅登录和百炼 API 是两条独立路径。工作台不会读取订阅凭据或替你切换计费方式。若官方客户端当前使用 API Key，仍会按该配置调用。请使用支持[非交互模式和工具调用上限](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)的版本。

## 数据边界和限制

- 本地服务只监听 IPv4 回环地址。请在自己的电脑上使用，不要把端口代理到公网或共享网络。内置界面没有多用户权限系统。
- 同一服务的页面共享本机服务管理的连接。本机其他能访问服务的程序也可能调用已连接的模型。关闭工作台不会停止服务。离开电脑前请断开连接或停止服务。网页版请在官网退出登录，撤销 API Key 也需到服务商官网操作。
- 文件正文直接插入任务，发送前可以修改。选用云端客户端时，内容会发给对应服务商。协作和接力都可能把本地模型的结果发给后续云端模型。若需要离线推理，请只选择确认在本机运行的 Ollama 模型。
- 任务历史以明文保存在当前浏览器的本地存储，最多 20 条，空间紧张时更少，可逐条删除或清空。服务端不维护任务数据库。官方客户端和服务商可能另有日志与留存策略。
- 当前版本处理文本，命令行客户端在独立临时目录运行，按各家能力限制工具使用。它不提供代码仓库写入、无人值守后台队列或完整操作系统隔离。请仅安装可信的官方客户端并保持更新。
- 同一工作台一次运行一个任务。原始任务最多 12000 个字符，主模型给每个参与者分配的子任务最多 1000 个字符。自动调用每步超时 5 分钟，客户端输出上限 1 MiB。停止执行、刷新或关闭工作台会中止工作台正在进行的请求。已在官网发送的任务需在官网处理，已提交的内容和费用无法撤回。

## 从源码运行

```sh
git clone https://github.com/Riro-deddo/Concentus.git
cd Concentus
npm ci
npm run build
npm test
npm start
```

前端使用 React、TypeScript 和 Vite。构建完成后，Node.js 服务直接提供静态页面和本地接口，无需再运行开发服务器。端口被占用时，可在启动前设置环境变量 `PORT`。端口改变后，浏览器会使用独立的历史存储空间。

- [任务引擎](server/engine.mjs) 负责校验、超时与离线演练，[协作流程](shared/workflow.mjs) 负责组织提案、并行讨论、检验与按预算续写。
- [客户端适配](server/providers.mjs) 负责探测、登录和受限调用。提示文本通过标准输入或本机 HTTP 请求传递。
- [连接管理](server/connections.mjs) 负责内存中的密钥和会话。[厂商清单](shared/cloud.json) 记录固定的 HTTPS 接口、密钥入口、模型 ID 和文档链接。
- [目录同步](server/catalog.mjs) 负责定时更新与本地缓存。[账号发现](server/discovery.mjs) 查询服务商可见模型。[选模策略](shared/policy.mjs) 只在任务确认前应用。
- [图标匹配](shared/publisher.mjs) 根据发布方、别名和模型系列识别品牌。[构建时](vite.config.mjs) 自动收录 Lobe Icons 和 `src/publishers` 下的本地图标。新增厂商可以按发布方 ID 保存 SVG、PNG 或 WebP，单色图标用 `-mono.svg` 结尾，补充来源声明再构建。无需逐条维护模型版本。
- [HTTP 服务](server/http.mjs) 校验请求来源，使用 NDJSON 按步骤返回状态与完整答案。
- [测试](test) 使用临时子进程、模拟客户端和本地回环接口，无需真实账号，不消耗模型额度。真实服务可用性仍需用各自的账号验证。

## 作者与许可

[Riro-deddo](https://github.com/Riro-deddo) · Copyright © 2026 Riro-deddo

项目采用 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)，标识为 `LicenseRef-MITNC-1.0`。依据[上游文本](https://github.com/the-shop/mitnc)，第 2 条对 Anthropic 及相关主体保留权利，第 2(c) 条允许独立第三方为自己的非 Anthropic 目的选择工具。由于存在主体限制，本项目按[开放源代码定义第 5 条](https://opensource.org/osd)标为源码可用。第三方代码、图标和商标见[第三方组件声明](THIRD_PARTY_NOTICES.md)。
