# Concentus 个人网关

[English](#personal-gateway) · [返回项目](../README.md)

需要把厂商 API Key 留在自己的服务端时，可以单独部署 [worker.mjs](worker.mjs)。它适合个人使用，只向一个固定的 HTTPS 上游发送文本任务。GitHub Pages 只托管前端，仓库没有提供公共网关。

## 配置和接入

1. 在你控制的、支持 ES 模块和 Web Streams 的 Workers 环境中创建一个服务。以 `worker.mjs` 为入口，支持 `fetch(request, env)` 即可，无需安装依赖。为网关启用 HTTPS。
2. 在服务端设置下表中的环境变量。把两项机密值设为平台的加密机密，避免把值写进源代码、网页、URL、截图或构建配置。
3. 在服务商处限制总金额和调用频率。发布自己的网关后，在 Concentus 网页版选择「模型与 API」，用个人网关地址（如 `https://gateway.example.com/v1`）和 `GATEWAY_TOKEN` 连接。不要把厂商 API Key 填到网页中。
4. 先刷新模型列表，核对手工配置的模型 ID。这一步不会请求上游，也不能证明账号拥有调用权限。再发送一条无敏感信息的短任务验证流式输出。模型调用可能产生费用。

| 变量 | 配置 |
| --- | --- |
| `ALLOWED_ORIGIN` | 唯一允许的 HTTPS 网页来源。使用项目的 GitHub Pages 时填 `https://riro-deddo.github.io`，不含 `/Concentus/` 或结尾斜杠。 |
| `UPSTREAM_BASE_URL` | 可信的 OpenAI 兼容服务根地址，如 `https://api.example.com/v1`。包含厂商要求的版本路径，网关追加 `/chat/completions`。 |
| `MODELS` | 允许的模型 ID，按英文逗号分隔，最多 32 个，例如 `model-a,provider/model-b`。 |
| `UPSTREAM_API_KEY` | 服务端机密。使用独立、低额度的厂商密钥。 |
| `GATEWAY_TOKEN` | 服务端机密。用密码管理器单独随机生成 32 至 256 位，只用大小写英文字母、数字、`_` 和 `-`。不得复用或包含上游密钥。 |
| `MAX_INPUT_BYTES` | 可选。单次 JSON 请求体的 UTF-8 字节上限，默认 131072，最高 1048576。 |
| `MAX_OUTPUT_TOKENS` | 可选。单次请求允许指定的输出 Token 上限，默认 4096，最高 32768。网页的每次输出上限应小于或等于它。 |

## 行为和边界

- 只接受 `GET /v1/models`、`POST /v1/chat/completions` 和相应的浏览器预检。上游需支持 `max_tokens`、`stream_options.include_usage` 与流式聊天。只发送一条用户文本消息，不支持图片、工具调用、重定向或自动重试。
- 上游须以 `text/event-stream` 返回文本、结束原因和 `[DONE]`。超时为 120 秒，流总量最多 8 MiB，回复文本最多 64000 个 UTF-16 代码单元。输出不完整时会报错，已发生的调用仍可能计费。超限时优先降低网页的每次输出预算或缩短任务。
- 跨域限制按来源生效，同一域名的其他项目可能共享来源。敏感任务建议将前端部署到独立域名。来源检查不能代替访问码。持有访问码的人可能消耗你的额度，泄露后请立即在服务端更换。
- 示例本身不持久保存内容，也不写入日志。网关托管方和模型服务商仍会处理请求。核查两端的日志和保留设置，避免采集请求头、正文和回复。示例没有累计计费控制、用户管理或限流，不适合作为公共服务直接开放。

在仓库根目录运行 `node --test test/pages-gateway.test.mjs`，可使用模拟上游离线检查。该测试不部署服务，也不消耗模型额度。

---

# Personal gateway

[Back to Concentus](../README.md)

Deploy [worker.mjs](worker.mjs) separately to keep a provider API key on your server. This personal gateway sends text tasks to one fixed HTTPS upstream. GitHub Pages serves the frontend only. The repository provides no hosted gateway.

## Setup

1. Create a service you control in a Workers-compatible environment with ES modules and Web Streams. Use `worker.mjs` as the `fetch(request, env)` entry point. No dependencies are required. Enable HTTPS.
2. Set the environment variables below. Store both secrets in the host's secret manager. Keep values out of source files, web pages, URLs, screenshots and build settings.
3. Set spending and rate limits with your provider. After deploying the gateway, open **Models & APIs** in Concentus on the web. Use your gateway URL, such as `https://gateway.example.com/v1`, and `GATEWAY_TOKEN`. Keep the provider API key off the web page.
4. Refresh the model list to check your configured IDs. This reads the local allowlist, so it cannot verify provider access. Send a short, non-sensitive task to check streaming. Calls may incur charges.

| Variable | Setting |
| --- | --- |
| `ALLOWED_ORIGIN` | One exact HTTPS frontend origin. For the project's GitHub Pages site, use `https://riro-deddo.github.io` without `/Concentus/` or a trailing slash. |
| `UPSTREAM_BASE_URL` | Trusted OpenAI-compatible root, such as `https://api.example.com/v1`. Include the provider's version path. The gateway appends `/chat/completions`. |
| `MODELS` | Up to 32 comma-separated model IDs, such as `model-a,provider/model-b`. |
| `UPSTREAM_API_KEY` | Server secret. Use a dedicated provider key with a low spending limit. |
| `GATEWAY_TOKEN` | Server secret. Generate a separate random 32–256 character token with a password manager, using letters, digits, `_` and `-`. Do not reuse or embed the upstream key. |
| `MAX_INPUT_BYTES` | Optional UTF-8 byte limit for each JSON request body. Defaults to 131072, maximum 1048576. |
| `MAX_OUTPUT_TOKENS` | Optional cap on requested output tokens per call. Defaults to 4096, maximum 32768. The web app's per-call output setting must fit this limit. |

## Behavior and limits

- The gateway accepts only `GET /v1/models`, `POST /v1/chat/completions` and matching CORS preflight requests. The upstream must support `max_tokens`, `stream_options.include_usage` and streaming chat. Each request sends one user text message. Images, tools, redirects and automatic retries are disabled.
- The provider must return `text/event-stream` with text, a finish reason and `[DONE]`. Limits are 120 seconds, 8 MiB of streamed data and 64000 UTF-16 code units of reply text. An incomplete reply fails, but the provider may still charge for the call. Reduce the requested output budget or shorten the task if needed.
- Other paths on the same domain share an origin. Use a dedicated frontend origin for sensitive work. Origin checks complement the gateway token. Anyone with that token could spend your budget. Rotate it on the server if exposed.
- This example writes no logs and stores no content. Both the gateway host and the provider still process requests. Review their logging and retention policies and disable header, request and response capture. The example has no cumulative billing controls, user management or rate limiting. Keep it private.

Run `node --test test/pages-gateway.test.mjs` from the repository root for an offline test with a simulated provider. The test neither deploys the gateway nor incurs model charges.
