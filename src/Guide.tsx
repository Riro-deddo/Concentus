import { t } from './i18n'
import { ArrowUpRight, FlaskConical } from 'lucide-react'
import './guide.css'

export function Guide({ connect, demo }: { connect: () => void; demo: () => void }) {
  return (
    <div className="guide task-guide">
      <h1>{t('使用指南', 'Guide')}</h1>
      <p>
        <b>{t('工作区', 'Workspace')}</b>{' '}
        {t(
          '勾选项目文件并输入任务，核对每个模型的文件清单。检验模型会收到全部未排除文件，协作内容可能转述原文。仅本地文件要求全组使用本机 Ollama。默认先看差异再应用，可改为只读或自动写入。撤销仅覆盖本次会话最近的一批修改。',
          'Select files and enter a task to review each model’s file list. The reviewer gets all included files. Contributions can quote them. Local-only files require an all-local Ollama team. Review edits by default, or choose read only or auto-write. Undo covers the latest batch in this session.',
        )}
      </p>
      <p>
        <b>{t('协作留言板', 'Collaboration board')}</b>{' '}
        {t(
          '所有模式都能点气泡打开临时任务板，重启本地服务会清空。长期留言请打开项目后切到留言板，添加成员，再选择公开或 @ 某个模型。可置顶决定、加入任务或在讨论中插话。读写本地留言不调用模型。确认次数和预算后才开始回复。离开留言板会停止自动回复，未读留言下次可继续处理。',
          'Open the task board in any mode. Restarting the local service clears it. For lasting notes, use the project board. Add members, post to everyone or address one model. Pin decisions, add a message to a task or intervene. Local reading and writing make no model calls. Confirm a limit to start replies. Leaving stops automation and retains unread messages.',
        )}
      </p>
      <p>
        <b>{t('项目快照', 'Snapshots')}</b>{' '}
        {t(
          '每次写入前备份受影响的文件。重新打开原项目，预览差异并按文件恢复。快照和密钥都保存在本机应用数据中，每个项目保留最近 30 天内最多 20 批。',
          'Each write backs up affected files. Reopen the project to preview a diff and restore selected files. Snapshots and the key stay in local app data. Each project keeps up to 20 batches for 30 days.',
        )}
      </p>
      <p>
        <b>{t('副本验证', 'Verify in copies')}</b>{' '}
        {t(
          '在待审方案中选择 Node 语法检查或测试。原版和修改版分别在临时目录运行，修改版通过后仍需确认才会写入。失败或中断后需重新验证。只运行可信代码，网络未隔离。',
          'Choose Node syntax checks or tests on a pending review. The original and proposed versions run in separate temporary folders. Confirm application after checks pass. Retry failed or interrupted checks. Only run trusted code. Network access is possible.',
        )}
      </p>
      <p>
        <b>{t('执行记录', 'Execution log')}</b>{' '}
        {t(
          '查看模型选择、复核和接力原因，区分已发起与发送前拦截。记录包含耗时、用量和费用来源，可随回答导出。失败或停止的请求仍可能计费。',
          'See why a model was chosen, reviewed or handed off. Check dispatch status, time, tokens and cost sources in the log or Markdown export. Failed or stopped calls can still incur charges.',
        )}
      </p>
      <p>
        <b>{t('任务预算', 'Task budget')}</b>{' '}
        {t(
          '执行前可设调用次数、单次输出 Token 或整次运行的美元上限。只有本地 Ollama 和可核价的 OpenRouter 文本模型支持金额限制。无法核价的费用会标为未知。续跑单独确认新预算。',
          'Before running, cap calls, output tokens per call or USD for the run. USD limits require local Ollama or verified OpenRouter text rates. Unknown costs are marked separately. Approve a fresh budget for a resumed run.',
        )}
      </p>
      <p>
        {t(
          '在终端选择 JavaScript 文件并勾选依赖，可检查语法、运行脚本或测试。命令需要单独确认。只运行可信代码，网络未隔离，命令产生的副作用无法撤销。',
          'Select a JavaScript file and its dependencies to check syntax, run a script or run tests. Confirm each command separately. Run only trusted code. Network access is possible and command side effects cannot be undone.',
        )}
      </p>
      <p>
        {t(
          '在侧栏点「我的模型」查看可用模型。回到「新建任务」输入要求，需要时点「＋」选择文件、文件夹或引用。先核对节选和收件人。选择模式和参与模型，再点发送箭头。确认前可以核对模型 ID、调用渠道和次数。',
          'Open My models in the sidebar to see what is available. In New task, enter a prompt and use + for files, folders and references. Check excerpts and recipients. Choose a mode and models, then click the send arrow. Review the model IDs, providers and call counts before confirming.',
        )}
      </p>
      <p>
        {t(
          '点页面右上角的 English 或在「设置」中切换界面语言。不会改写已保存的任务、回答或正在执行的任务。',
          'Switch languages in Settings or use 中文 in the top right. This does not change saved prompts, replies or tasks in progress.',
        )}
      </p>
      <div className="actions">
        <button className="primary" onClick={connect}>
          {t('模型连接', 'Connections')}
        </button>
        <button className="outline" onClick={demo}>
          <FlaskConical />
          {t('离线演练', 'Offline demo')}
        </button>
      </div>
      <p>
        {t(
          '离线演练只展示流程，不会调用模型或消耗额度。退出演练后恢复真实调用。',
          'The offline demo walks through the process without calling models or using credits. Leaving demo mode enables real calls again.',
        )}
      </p>
      <h2>{t('怎么分配任务', 'Choose a mode')}</h2>
      <p>
        <b>{t('单模型', 'Single')}</b>{' '}
        {t(
          '交给一个模型独立完成。使用官方客户端时可以留空模型 ID，沿用客户端的默认设置。',
          'One model handles the task. Leave the model ID blank to use the official client’s default model.',
        )}
      </p>
      <p>
        <b>{t('自动', 'Auto')}</b>{' '}
        {t(
          '按优先级选好候选模型。工作台在本机根据任务文字估计难度，不调用模型。通常直接作答选一个，交叉核对选两个，复杂任务选三个。指定的附件接收人优先保留。追问沿用候选列表，每次发送前请核对实际人选、附件和调用上限。',
          'Choose candidates in priority order. Auto estimates difficulty locally from the task text without calling a model. It normally picks one for a direct answer, two for a cross-check or three for a complex task. Named attachment recipients take priority. Follow-ups keep the candidate list. Check the actual recipients, files and call limit each time.',
        )}
      </p>
      <p>
        {t(
          '多人时每人独立首答一次，最后一位负责检验。交叉核对最多追加两次反例审查，复杂任务最多三次，每人最多承担一次。首答一致且都能引用所给原文时，可直接检验。要固定人选和分工，请切换到并行协作。',
          'With a team, each participant drafts once and the last also reviews. Auto can request up to two extra checks for a cross-check task or three for a complex task, at most one per participant. Matching drafts with quotes from the supplied text may go straight to review. Choose Team to set roles yourself.',
        )}
      </p>
      <p>
        <b>{t('并行协作', 'Team')}</b>{' '}
        {t(
          '至少选择两个模型。启用讨论时，首答只包含原任务、已选的历史上下文和各自获准接收的资料。本轮主模型的审查重点和其他回答会留到首答阶段结束后再分享。最后由主模型或你指定的模型检验。网页模型每步请新建对话。',
          'Select at least two models. With discussion enabled, drafts use the task, included history and each participant’s approved materials. The lead’s checks and peer answers are withheld until drafting ends. The lead or your chosen reviewer checks the result. Use a fresh web chat for each step.',
        )}
      </p>
      <p>
        <b>{t('实时讨论', 'Live discussion')}</b>{' '}
        {t(
          '首答相同也会保留。等每位参与者完成、跳过或失败后，再优先核对疑点、少数意见和缺少依据的一致答案。后续过滤重复回应。没有新观点或预算将尽时仍会进入检验。沉默、跳过和失败都不算同意。',
          'Even identical first drafts are kept. After everyone answers, skips or fails, checks prioritize open issues, minority positions and unsupported agreement. Duplicate replies are filtered. Review can start when there is nothing new or the budget runs low. Silence, skips and failures never count as agreement.',
        )}
      </p>
      <p>
        {t(
          '在并行对比或团队任务结束后，点「查看差异」可任选两份回答。相同内容默认折叠，点上下箭头逐处核对，也可筛选数字变化或查看原文。对比在本机完成，不调用模型。',
          'After a Compare or Team task, choose “Show changes” to compare two answers. Identical passages start collapsed. Use the arrows to step through changes, filter by numbers or read the originals. Comparison runs locally without model calls.',
        )}
      </p>
      <p>
        <b>{t('匿名互评', 'Blind review')}</b>{' '}
        {t(
          '主模型先定标准。每个模型独立作答，再评审其他人的答案，最后由检验模型整合。两位模型最多调用 6 次，每增加一位最多增加 2 次。代号每次随机分配，原文可能暴露身份，网页端请为每一步新建对话。',
          'The lead sets criteria. Each model writes independently and reviews only the others’ answers. The final reviewer combines the findings. Two models use up to six calls. Each additional model adds up to two. Labels are randomized. Text can reveal identity, so use a fresh web chat for each step.',
        )}
      </p>
      <p>
        <b>{t('手动实时讨论的调用预算', 'Call budget for manual live discussions')}</b>{' '}
        {t(
          '留空时按开场 1 次、每位模型 1 份提案和最多 1 至 3 次回应、检验 1 次计算。也可指定更低的总次数。例如 9 个模型至少需要 11 次，填写 14 次就有 3 次回应机会。表态、失败和手动回填也占用次数。这里统计的是调用次数，实际费用取决于各渠道用量。',
          'Leave this blank to allow one opening, a proposal per model, one to three reply slots per model, plus a final review. Nine models require at least 11 calls. A budget of 14 allows three additional replies. Votes, failed calls and manual replies count. Actual charges depend on provider usage.',
        )}
      </p>
      <p>
        {t(
          '选择逐轮讨论时，各模型等齐上一轮回复后再讨论。选择「仅分工」时，各自的报告只交给检验模型。',
          'In rounds, everyone waits for the previous round to finish. In assignment-only mode, only the reviewer receives the individual reports.',
        )}
      </p>
      <p>
        {t(
          '支持流式输出的接口会逐段显示公开答复，其他参与者只能读到已经完成的发言。Codex 命令行等渠道在回复完成后整条显示，网页版仍需手动回填。',
          'Supported APIs stream public text as it arrives. Participants see completed messages only. Some clients, including Codex CLI, show the full reply when complete. Web apps require you to paste replies manually.',
        )}
      </p>
      <p>
        <b>{t('并行对比', 'Compare')}</b>{' '}
        {t(
          '让各模型独立回答同一个问题，便于并排比较。一个模型失败不影响其他模型。',
          'Models answer independently so you can compare their responses side by side. A failure does not stop the other models.',
        )}
      </p>
      <p>
        <b>{t('模型接力', 'Relay')}</b>{' '}
        {t(
          '排好顺序，设置每一棒的输出预算。模型完成任务就停止。预计输出达到预算的 85% 左右且任务还没做完时，模型应交代进度和待办。 下一棒会收到原始任务、已有成果和交接说明，接着往下写。若服务明确报告长度截断，工作台会保留已返回的内容并尝试续接。',
          'Choose the order and output budget for each leg. The relay stops when the task is complete. If work remains near 85% of the budget, the model should leave progress notes and next steps. The next model receives the original task, draft and handoff. An explicit provider cutoff can also trigger a handoff.',
        )}
      </p>
      <p>
        {t(
          '输出预算按 Token 计算，无法据此判断账号余额或剩余上下文。支持输出限制的接口会设置上限，其他客户端和网页版依赖模型遵循提示。网页版需手动贴回完整回复，保留交接说明。',
          'The output budget counts tokens. It cannot determine your remaining account credit or context window. Supported APIs enforce the limit. Other clients and websites rely on the model following instructions. Paste the full web reply, including handoff notes.',
        )}
      </p>
      <p>
        {t(
          '实时讨论中可向上滚动查看先前的发言。结束后点「全部发言」可回看对话。逐轮讨论可在「模型交流记录」中按轮查看。接力进度可在「接力记录」中查看。点「导出」可保存原始任务、交流记录和结果。',
          'Scroll up to read earlier messages. Open Transcript to review a live discussion, Discussion log for individual rounds, or Relay log for progress between models. Export saves your task, discussion and results.',
        )}
      </p>
      <p>
        {t(
          '展开「协作依据」查看采纳理由、分歧和待核实项。点「查看原文」核对发言。独立首答任务的「逐轮变化」会列出有原文可查的修订及其原因。没有记录时，无法据此判断是否达成共识。',
          'Expand Review evidence for decisions, disputes and open questions. Choose View original to inspect a passage. For independent drafts, Changes by round shows traceable revisions and their reasons. Missing records tell you nothing about agreement.',
        )}
      </p>
      <p>
        {t(
          '「匹配资料」统计发言者收到的附件正文和任务中以「资料：」开头的单行原文。题内资料合计为一份，任务指令不算依据。多人引用同一份材料仍算一份。模型配置数、引文数都不能证明证据相互独立，事实和测试结果请另行核实。',
          'Matched materials include the attachments a speaker received and lines beginning with “Material:” in the task. Those lines together count as one source. Instructions do not qualify. Repeated citations of one document count once. Model configurations and quote counts cannot prove independence. Verify facts and tests separately.',
        )}
      </p>
      <h2>{t('常用组合、最近和历史记录', 'Presets, recent setups and history')}</h2>
      <p>
        <b>{t('继续对话', 'Continue the conversation')}</b>{' '}
        {t(
          '在结果下方展开「引用回答」。独立对比默认各自引用，切换到共享时会要求确认。发送前请核对各模型的上文与资料。追问单独保存，删除原记录后，后续记录和导出仍可能保留先前问答。',
          'Open Include answers. Compare keeps follow-ups separate by default. Sharing requires confirmation. Check each model’s history and material first. Later entries and exports can retain earlier turns after you delete the original.',
        )}
      </p>
      <p>
        {t(
          '不同任务的追问草稿互不影响。「设置 → 本机保存草稿」默认关闭，开启后输入内容会在本机明文保留 7 天。桌面端可另行确认加密暂存待审修改，重开同一目录后仍需确认应用。',
          'Each task has its own follow-up draft. Settings → Save drafts on this device is off by default. Enable it to keep inputs in plain text for seven days. On desktop you can then save a pending review separately in encrypted form. Reopen the same folder and confirm before applying it.',
        )}
      </p>
      <p>
        {t(
          '点「常用组合」旁的「＋」，选择执行模式和参与模型。并行协作可指定主模型、检验模型和讨论方式，接力可调整顺序和每棒预算。点组合旁的「…」可修改或删除。也可在任务页点「保存为常用组合」收藏当前配置。',
          'Use the plus button beside Presets to choose a mode and models. For Team, select the lead, reviewer and discussion style. For Relay, set the order and token budget. Use the menu beside a preset to edit or delete it. You can also save the current setup from the task page.',
        )}
      </p>
      <p>
        {t(
          '「最近」从本地历史中列出最近用过的 10 种多模型搭配，自动去重。点击即可切换模型、模式、角色、讨论方式、调用预算或接力预算，保留输入框里的内容。点书签可加入常用组合，点叉号可从最近移除，不会删除任务。载入时不会自动执行任务。',
          'Recent shows the last ten distinct multi-model setups from your local history. Choose one to restore the models, roles, mode and budget without replacing your prompt or starting a task. Use the bookmark to save a preset or the × to remove a setup without deleting a task.',
        )}
      </p>
      <p>
        {t(
          '在侧栏点「搜索任务」，输入任务描述、模型名称或回答里的关键词，即可查找历史记录。在「历史记录」里点垃圾桶可删除单条，点分组标题旁的「清空」可删除全部。清空历史也会清空「最近」，常用组合会保留。',
          'Use Search tasks to find a prompt, model or keyword in a reply. The trash icon deletes a single task. Clearing history also clears Recent but keeps your presets.',
        )}
      </p>
      <h2>{t('模型与账号', 'Models and accounts')}</h2>
      <p>
        <b>{t('模型库', 'Model library')}</b>{' '}
        {t(
          '默认每日更新。智能榜选取有评分的前 30 款，默认评分来自 OpenRouter 收录的 Artificial Analysis 数据，覆盖范围可能与官网不同。可在「同步设置」中连接个人评分密钥，或关闭联网更新。',
          'The library updates daily by default. The leaderboard lists the 30 highest-scoring models with available scores. OpenRouter supplies Artificial Analysis data by default. Coverage may differ from the official site. Add your own scoring key or turn off updates in sync settings.',
        )}
      </p>
      <p>
        <b>{t('选模策略', 'Model selection')}</b>{' '}
        {t(
          '在任务页的模型选择菜单里添加模型，或打开模型设置。支持固定版本、跟随最新、智能优选、性价比优先或国内优先。以确认页显示的模型 ID 和渠道为准。',
          'Add or edit a model from the model picker. Choose a fixed version, follow the latest version, or prioritize intelligence, value or China-based providers. Check the exact model ID and provider before running.',
        )}
      </p>
      <p>
        <b>{t('客户端', 'Clients')}</b>{' '}
        {t(
          '「我的模型 → 客户端」分别检测桌面应用和命令行组件。若显示「仅桌面版」，点「安装」补齐组件，再点「登录」完成官方授权。展开「登录诊断」可核对授权和具体型号，确认后点「选用」。安装中断可继续下载或清理缓存。在「设置 → 健康检查与诊断」查看失败步骤。',
          'My models → Clients checks for desktop apps and command-line tools separately. For Desktop only, choose Install, then Sign in. Expand Sign-in diagnostics to check authorization and model access. Choose Use once connected. Resume interrupted downloads or clear them. Check Settings → Health & diagnostics for the failed step.',
        )}
      </p>
      <p>
        {t(
          'Windows x64 和 Mac 支持一键安装。先核对来源和下载量。工作台会校验指定版本的官方包，仅安装到当前用户的 ~/.concentus/clients。失败可重试或手动安装。',
          'On Windows x64 and Mac, check the source and size before choosing Install. Concentus verifies the pinned official package and installs it under ~/.concentus/clients for your account only. If it fails, retry or install manually.',
        )}
      </p>
      <p>
        {t(
          'Google 个人账号请选 Antigravity。Gemini CLI 适用于受支持的企业授权，点「登录」后在终端选择登录方式。若已进入对话，输入 /auth。授权后点「刷新状态」。本次运行中成功调用过的型号可用于工作区。',
          'Use Antigravity for a personal Google account. For supported enterprise access, choose Sign in, then select a method in the Gemini CLI terminal. At the chat prompt, enter /auth. After authorization, choose Refresh status. Run a task with the model in this session before using it in Workspace.',
        )}
      </p>
      <p>
        <b>Codex · Antigravity · Claude Code</b>{' '}
        {t(
          '点「登录」，在系统浏览器中完成授权。若网页未打开，点「重新打开授权页」会发起新授权，请使用最新页面。若需手动输入授权码，改用「终端登录」，仅在官方客户端的终端中输入新授权码。验证通过后点「选用」。',
          'Choose Sign in to authorize in your browser. Reopen authorization page starts a new sign-in. Use the newest page. If asked for a code, restart with Sign in via terminal and enter the new code only in the official CLI. Choose Use once verified.',
        )}
      </p>
      <p>
        <b>Qwen Code</b>{' '}
        {t(
          '有 chat.qwen.ai Plus 或 Pro 订阅时，点「登录」。官方 CLI 会临时启动受保护的本机服务。已有授权时先核实默认模型，否则会打开浏览器授权页。工作台不显示验证码或令牌。核实后点「选用」，重启后再点「登录」即可重新验证。',
          'For chat.qwen.ai Plus or Pro, choose Sign in. The official CLI starts a temporary, protected local service. It checks your default model if already authorized, or opens your browser for approval. Concentus hides codes and tokens. Choose Use once verified. After restarting, choose Sign in to verify again.',
        )}
      </p>
      <p>
        {t(
          '网页未打开时，点「重新打开授权页」。也可以选「终端登录」后输入 /auth。订阅授权中断后不会自动改用 API Key。要恢复原配置，点「已配置 API Key？」旁的「选用」并确认。后续任务可能按 API 计费。',
          'If the browser did not open, choose Reopen authorization page. You can also sign in via terminal with /auth. Interrupted subscription sign-in never switches to API billing automatically. To restore your settings, choose Use next to “Already set up an API key?” and confirm. Future tasks may incur API charges.',
        )}
      </p>
      <p>
        <b>Ollama</b>{' '}
        {t(
          '无需登录。Windows 安装包约 1.81 GB，不含模型。安装后会启动本机服务。已安装但未运行时点「启动」，再点「下载模型」前往模型库。',
          'No sign-in needed. The Windows download is about 1.81 GB and includes no models. Installation starts the local service. If it is stopped, choose Start. Get models opens the model library.',
        )}
      </p>
      <p>
        <b>{t('网页版', 'Web')}</b>{' '}
        {t(
          '点「打开官网」登录。桌面端在右侧浏览器打开，浏览器版用当前浏览器。可单选一家，或在「网页组合」选两到三家并行对比、按编号接力。复制任务后到官网粘贴并发送，点步骤名切回对应回复框，粘贴完整回答并核对后提交。和声不会读取网站密码或 Cookie。要自动收发，请用对应的 API Key。',
          'Choose “Open website” to sign in. The desktop app uses a separate side browser. The web edition uses your current browser. Use one site or select two or three in Web group for a comparison or a numbered relay. Copy the task, send it on the site, then choose the matching step and review the full reply before submitting. Concentus does not read website passwords or cookies. Use an API key for automatic calls.',
        )}
      </p>
      <p>
        <b>API</b>{' '}
        {t(
          '填写服务商的 API Key 和模型 ID。密钥仅保留在本机服务内存中，更换前先断开连接。每家 API 的「高级设置」可单独配置代理、暂停连接、限制调用和输出。测试连接不发送密钥或任务。代理和模型列表自动刷新默认关闭。',
          'Enter the provider API key and model ID. Keys stay in service memory. Disconnect before changing keys. Open Advanced settings for a provider to configure a proxy, pause calls or set usage limits. Testing sends no API key or task. Proxies and model list refresh are off by default.',
        )}
      </p>
      <p>
        <b>{t('发送与保存', 'Sending and storage')}</b>{' '}
        {t(
          '检测到凭据时先生成脱敏副本，检查内容再发送。输入前开启「临时任务」，本轮和追问不在本机保存对话草稿、历史或断点。「设置 → 本地存储」可设置历史保留时间。模型服务仍可能留存内容。',
          'If the check detects credentials, create a redacted copy and review it before sending. Turn on Temporary task before typing to skip local chat drafts, history and recovery for the conversation. Set history retention under Settings → Local storage. Providers may retain content.',
        )}
      </p>
      <p>
        <b>{t('接收范围与清理', 'Recipients and cleanup')}</b>{' '}
        {t(
          '确认时查看模型、会话账号代号、线路和资料。连接变化后请重新核对。追问的脱敏副本不带旧对话。打开「设置 → 本地存储 → 本地隐私体检」选择记录并预览删除范围。手选导出文件只检查。',
          'Review models, session account labels, routes and materials at confirmation. Check again after a connection change. Redacted follow-ups omit past turns. Open Settings → Local storage → Local privacy review to select records and preview deletion. Manually selected exports are read-only.',
        )}
      </p>
      <p>
        <b>{t('隐私检查中心', 'Privacy center')}</b>{' '}
        {t(
          '在设置中查看本次联网活动，暂停可选后台同步，检查日志片段，或选择已保存并启用代理的 API，点击「检测出口 IP」。GeoJS 会看到本次查询的出口 IP，位置为估算。分流或轮换代理访问模型时，出口可能不同。确认任务时可展开「发送预览」，检查时区、路径和资料范围。',
          'In Settings, review network activity, pause optional background sync, check a log excerpt locally or select an API with an enabled, saved proxy and click Check exit IP. GeoJS sees the exit IP for this lookup. Location is approximate. Split or rotating routes can differ for model traffic. At confirmation, open Send preview to review time zones, paths and shared material.',
        )}
      </p>
      <p>
        <b>{t('账号', 'Accounts')}</b>{' '}
        {t(
          '华为云盘古 IAM 子用户或本机 Open WebUI 可以用账号密码登录。密码仅用于换取会话，本机最多保留会话 15 分钟。请勿输入其他网站的密码。',
          'Use a Huawei Cloud IAM sub-user or a local Open WebUI account. Passwords are exchanged for sessions that are kept locally for up to 15 minutes. Never enter passwords for other websites.',
        )}
      </p>
      <h2>{t('数据与额度', 'Data and usage')}</h2>
      <p>
        {t(
          '输入框估算任务和已选共享文字的 Token 数。讨论和历史上下文会增加实际用量。结果页的「Token 用量」按模型列出渠道上报的输入和输出。余额和费用请以服务商为准。',
          'The input estimate covers the prompt and selected material. Discussion and history add tokens. Expand Token usage in Results to see input and output by model when reported. Check your provider for remaining credit and fees.',
        )}
      </p>
      <p>
        {t(
          '接力每完成一次交接，浏览器就把已有正文和进度存入本机历史。中断后，打开这条记录，点「继续接力」，核对下一棒并确认。已完成的步骤不会重跑。正在生成且尚未交接的文字无法恢复。',
          'After each handoff, the browser saves the draft and progress in local history. Open an interrupted task, choose Resume relay and confirm the next model. Completed steps are skipped. Text still being generated at interruption cannot be restored.',
        )}
      </p>
      <p>
        {t(
          '任务附件默认仅自己可见。自动模式发送附件前需要单独勾选确认。定向资料可能被回答或交接内容转述给同组成员。Open WebUI 也可能将内容发给云端。每次调用都可能消耗额度或产生费用。',
          'Task attachments start as Only me. Confirm attachment sharing separately in Auto. Answers and handoffs may repeat directed material to other participants. Open WebUI may forward content to cloud providers. Each call may use credits or incur charges.',
        )}
      </p>
      <p>
        {t(
          '在侧栏「任务工作台」设置并发上限，超出的任务自动排队。等待网页回复时可继续其他任务，每次自动调用最长等待 5 分钟。在执行页点停止，或关闭、刷新页面即可中止任务。已发出的内容无法撤回。最近记录与未完成断点各保留最多 20 条，受本机空间限制。',
          'Set concurrency in the sidebar Task desk. Extra tasks queue automatically. Other tasks can run while you enter a web reply. Each automatic call times out after five minutes. Stop the task from Results, or close or refresh the page. Content already sent cannot be recalled. History keeps up to 20 recent tasks and 20 open checkpoints, subject to available storage.',
        )}
      </p>
      <p>
        <a className="text" href="https://github.com/Riro-deddo/Concentus" target="_blank" rel="noreferrer">
          {t('Concentus · 和声', 'Concentus')} <ArrowUpRight />
        </a>
        {' · MITNC-1.0'}
      </p>
      <p>
        {t('开发者', 'Developers')}{' '}
        <a className="text" href="https://github.com/Riro-deddo" target="_blank" rel="noreferrer">
          Riro-deddo
        </a>
        {' · '}
        <a className="text" href="https://github.com/RS0077" target="_blank" rel="noreferrer">
          RS0077
        </a>
      </p>
    </div>
  )
}
