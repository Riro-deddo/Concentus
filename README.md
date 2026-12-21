# Concentus · 和声

把同一个文本任务交给你电脑上已有的 AI 客户端。可以指定一个模型、并排看几份独立答案，也可以让下一个模型接着上一份答案完成任务。

[下载免构建版](https://github.com/Riro-deddo/Concentus/releases/latest) · [接入账号](#接入账号) · [设计与同类项目](docs/design.md) · [许可](LICENSE)

![在 Concentus 选择两个模型并预览并行路径](docs/workbench.png)

## 先跑一次

1. 准备 [Node.js](https://nodejs.org/) 22.12 或更高版本，推荐使用 24 LTS。到 [Releases](https://github.com/Riro-deddo/Concentus/releases/latest) 下载 `Concentus-0.1.0.zip`，解压到本机。GitHub 自动生成的 Source code 压缩包需要自行构建。
2. Windows 双击 `start.cmd`，macOS 或 Linux 在解压目录运行 `node server/index.mjs --open`。默认地址为 <http://127.0.0.1:43121>，保留终端窗口，按 Ctrl+C 停止。
3. 在「模型连接」里点击「重新检测」。已经登录的客户端可直接选用。没有可用账号时，先点「离线演练」，回到任务页点「开始演练」，用本地固定示例走一遍流程。演练不会调用模型。
4. 在「新建任务」输入内容或添加 UTF-8 文本文件，勾选参与模型后按 Ctrl+Enter 或点击「开始执行」。确认接收内容的客户端和调用次数后再发送。结果可复制或导出为 Markdown。

## 选择工作方式

| 模式 | 用法 | 模型能看到什么 |
| --- | --- | --- |
| 单模型 | 选一个客户端，必要时指定模型 ID | 原始任务 |
| 并行对比 | 勾选 2 到 6 项，同时独立作答。某项失败不影响其他项 | 相同的原始任务，不含其他答案 |
| 模型接力 | 设置 2 到 6 步的顺序和各步要求。上一步失败会跳过后续步骤 | 原始任务、本步要求和紧邻上一棒的完整输出 |

例如，用「写作接力」把访谈稿改成公告。第一棒提取事实并标出存疑信息，第二棒起草，第三棒对照原文检查日期和数字。希望每一步都能看到的约束，请写在原始任务中。

点击模型卡片的下拉箭头可指定模型 ID，留空会使用该客户端的默认选择。「添加模型」可为同一个客户端配置多个模型或重复使用同一模型。每个选中项都会单独调用一次，平台不会自动追加总结请求。

## 接入账号

在本机安装需要的官方客户端，按官方流程登录。Concentus 复用命令行客户端的授权，不读取浏览器 Cookie，不要求把密码、令牌或 API 密钥填进网页。网页已登录不代表命令行也已登录。实际可用的模型和额度由账号、客户端配置和服务条款决定。

| 来源 | 本机准备 | 注意事项 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/cli/) | `codex login` | 选择使用 ChatGPT 登录。调用使用只读、临时会话，忽略用户自定义配置，默认模型由客户端决定 |
| [Antigravity CLI](https://antigravity.google/docs/cli/reference/) | `agy login` | Google 个人账号优先选此项。若有多个可用模型，请填写该客户端支持的 ID |
| [Gemini CLI](https://geminicli.com/docs/get-started/authentication/) | `gemini` | 面向仍受支持的企业授权等场景。个人账号请看 [Google 迁移公告](https://github.com/google-gemini/gemini-cli/discussions/28017) |
| [Claude Code](https://code.claude.com/docs/en/setup) | `claude auth login` | 直接启动本机官方 CLI，使用该客户端已有的授权 |
| [Ollama](https://ollama.com/download) | 启动服务，运行 `ollama list` | 从本机已下载的模型中选择。连接固定为 `127.0.0.1:11434`，过滤已标识的云端模型 |

Windows 检测到尚未登录的受支持客户端时，可以从「模型连接」打开官方登录窗口。其他系统直接使用表中的命令。登录完成后点击「重新检测」。显示「已安装」说明检测到了程序，授权仍待验证。「已连接」也不保证每个模型都有可用额度。

## 数据边界和限制

- 本地服务只监听 IPv4 回环地址。请在自己的电脑上使用，不要把端口代理到公网或共享网络。内置界面没有多用户权限系统。
- 文件正文直接插入任务，发送前可以修改。选用云端客户端时，内容会发给对应服务商。接力可能把本地模型的结果发给后续云端模型。若需要离线推理，请只选择确认在本机运行的 Ollama 模型。
- 任务历史以明文保存在当前浏览器的本地存储，最多 20 条，空间紧张时更少，可逐条删除或清空。服务端不维护任务数据库。官方客户端和服务商可能另有日志与留存策略。
- 当前版本处理文本，命令行客户端在独立临时目录运行，按各家能力限制工具使用。它不提供代码仓库写入、无人值守后台队列或完整操作系统隔离。请仅安装可信的官方客户端并保持更新。
- 同一服务一次运行一个任务。原始任务最多 12000 个字符，每步要求最多 1000 个字符。单步超时 5 分钟，客户端输出上限 1 MiB。停止执行、刷新或关闭页面会中止正在进行的请求，已提交的内容和费用无法撤回。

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

- [任务编排](server/engine.mjs) 负责校验、并发执行、接力、超时与离线演练。
- [客户端适配](server/providers.mjs) 负责探测、登录和受限调用。提示文本通过标准输入或本机 HTTP 请求传递。
- [HTTP 服务](server/http.mjs) 校验请求来源，使用 NDJSON 按步骤返回状态与完整答案。
- [测试](test) 使用临时子进程、模拟客户端和本地回环接口，无需真实账号，不消耗模型额度。真实服务可用性仍需用各自的账号验证。

## 作者与许可

[Riro-deddo](https://github.com/Riro-deddo) · Copyright © 2026 Riro-deddo

项目采用 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)，标识为 `LicenseRef-MITNC-1.0`。依据[上游文本](https://github.com/the-shop/mitnc)，第 2 条对 Anthropic 及相关主体保留权利，第 2(c) 条允许独立第三方为自己的非 Anthropic 目的选择工具。由于存在主体限制，本项目按[开放源代码定义第 5 条](https://opensource.org/osd)标为源码可用。第三方代码、图标和商标见[第三方组件声明](THIRD_PARTY_NOTICES.md)。
