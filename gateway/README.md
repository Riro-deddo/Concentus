# Concentus 个人网关

[English](#personal-gateway) · [打开网页版](https://riro-deddo.github.io/Concentus/) · [返回项目](../README.md)

**一个网关地址、一份访问码，连接多家模型。** 在自己的服务端配置一次，之后在网页上选择模型即可自动协作，无需逐条复制回答。每家都需要单独开通 API 权限，官网聊天登录和会员权益不能代替 API 授权。GitHub Pages 仅托管前端，本项目不提供公共网关或免费额度。

## 部署一次

1. 在能访问所选官方接口的环境创建 HTTPS 服务。以 [Cloudflare Workers](https://developers.cloudflare.com/workers/get-started/dashboard/) 为例，创建 Worker，将 [worker.mjs](worker.mjs) 的完整内容作为 ES 模块入口部署。也可使用其他支持 `fetch(request, env)` 和 Web Streams 的环境，无需安装依赖。
2. 在 Worker 设置的 [Variables and Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) 中添加以下两项，再从下表选择至少一行，填入该行的**密钥和模型列表**。未使用的组请完全省略。将所有访问码和 API Key 保存为 Secret，勿写进代码、网页源码、URL、截图或构建配置。
   - `ALLOWED_ORIGIN` 设为 `https://riro-deddo.github.io`。自托管前端时改为你的 HTTPS 来源，不含路径或末尾斜杠。
   - `GATEWAY_TOKEN` 用密码管理器随机生成，长度 32 至 256 位，只含英文字母、数字、`_` 和 `-`，避免以 `sk-` 开头。各项机密须独立，不能相同或相互包含。
3. 在各厂商设置金额、速率限制，部署配置。打开网页版的「模型与 API」→「国内模型」，输入自己的地址（如 `https://gateway.example.com/v1`）和 `GATEWAY_TOKEN`，连接后自动读取全部已配置模型。只在自己的可信设备上勾选「记住此网关 30 天」。如果所选模型都来自已记住的网关，刷新后会尝试恢复组合和预算，不会自动发送任务。
4. 先核对列表，再分别发送简短、无敏感信息的任务。刷新列表只读服务端配置，不验证实际调用权限。选中两个已验证的模型后可测试自动协作，单次任务可能触发多次付费请求。

## 选择模型

| 厂商与官方接口说明 | 服务端机密 | 服务端模型列表示例 | 网页中的模型 ID |
| --- | --- | --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/zh-cn/) | `DEEPSEEK_API_KEY` | `DEEPSEEK_MODELS=deepseek-flash` | `deepseek/deepseek-flash` |
| [豆包 · 火山方舟北京区](https://docs.volcengine.com/docs/ark/chat-api?lang=zh) | `DOUBAO_API_KEY` | `DOUBAO_MODELS=doubao-seed-2-2-turbo-261215` | `doubao/doubao-seed-2-2-turbo-261215` |
| [Kimi · 中国大陆站](https://platform.kimi.com/docs/api/chat) | `KIMI_API_KEY` | `KIMI_MODELS=kimi-k3.1-pro` | `kimi/kimi-k3.1-pro` |

- 示例请替换成账号已开通的原始 ID，豆包也可使用 `ep-…` 接入点 ID。按英文逗号分隔，每组最多 32 个，区分大小写，不能重复。内置厂商 ID 不带斜杠，网页显示时自动加前缀，含前缀最长 256 字符。
- 网关将以上三组分别固定到 `https://api.deepseek.com`、`https://ark.cn-beijing.volces.com/api/v3` 和 `https://api.moonshot.cn/v1`，只向对应地址的 `/chat/completions` 发送原始模型 ID 和该厂商的密钥。失败时不会自动重试、重定向或切换厂商。
- 旧版通用上游可单独使用或与内置厂商并存。一起设置 `UPSTREAM_BASE_URL`（如 `https://api.example.com/v1`）、`UPSTREAM_API_KEY` 和 `MODELS`（如 `model-a,provider/model-b`）。原有 ID 保持不变。混合部署时，请避开 `deepseek/`、`doubao/` 和 `kimi/` 前缀，防止混淆。只填部分配置或出现冲突时，整个网关会拒绝请求。

## 用量、权限与维护

- `MAX_INPUT_BYTES` 限制每次请求体的 UTF-8 字节数，默认 131072，最高 1048576。`MAX_OUTPUT_TOKENS` 限制每次可请求的输出 Token 数，默认 4096，最高 32768。网页每次输出预算不能超过它。DeepSeek 和通用接口使用 `max_tokens`，豆包和 Kimi 使用 `max_completion_tokens`。请选择支持相应参数和流式聊天的模型。
- 仅开放 `GET /v1/models`、`POST /v1/chat/completions` 和相应的跨域预检。每次发一条用户文本，协作时内容可能包含先前模型的回答。网关请求 `stream_options.include_usage`，读取回复末尾或独立统计块中的用量。实际费用以厂商账单为准。
- 回复须以 `text/event-stream` 返回正文、结束原因和 `[DONE]`。上限为 120 秒、8 MiB 流数据及 64000 个 UTF-16 代码单元的回复文本。中断或超限仍可能计费。遇到错误请先核对权限、区域、模型 ID、额度和预算。
- 访问码持有人可调用全部已配置模型。移除浏览器里的连接不会撤销访问码。设备丢失或访问码泄露时，立即更新服务端 `GATEWAY_TOKEN` 并重新部署，再在可信设备重新连接。若厂商密钥泄露，先在该厂商控制台撤销，再更新对应 Secret 并部署。
- 同一域名的其他路径共享来源。敏感任务建议独立部署前端。示例不写日志、不持久化任务，托管方和模型厂商仍会处理请求，请核查两端日志与保留设置。示例不含累计额度、用户管理或限流功能，仅供个人使用。

在仓库根目录运行 `node --test test/pages-gateway.test.mjs` 可使用模拟上游离线检查，不会部署服务或使用模型额度。

---

# Personal gateway

[Open the web app](https://riro-deddo.github.io/Concentus/) · [Back to Concentus](../README.md)

**Connect several providers with one gateway URL and one token.** Configure your server once, then select models for automatic collaboration without copying replies between sites. Each provider requires separate API access. Web chat sign-ins and subscriptions do not grant the gateway that access. GitHub Pages serves the frontend only. The project provides no hosted gateway or free credits.

## One-time setup

1. Create an HTTPS service that can reach your chosen providers. For example, create a [Cloudflare Worker](https://developers.cloudflare.com/workers/get-started/dashboard/) and deploy the full contents of [worker.mjs](worker.mjs) as its ES module entry point. Other runtimes with `fetch(request, env)` and Web Streams also work. No dependencies are required.
2. In the Worker's [Variables and Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) settings, add the two values below. Choose at least one row in the provider table and supply **both its key and its model list**. Omit unused groups entirely. Store every token and API key as a Secret. Keep them out of source files, URLs, screenshots and build settings.
   - Set `ALLOWED_ORIGIN` to `https://riro-deddo.github.io`. For a self-hosted frontend, use its exact HTTPS origin without a path or trailing slash.
   - Generate a random `GATEWAY_TOKEN` with a password manager. Use 32–256 letters, digits, `_` or `-` and avoid the `sk-` prefix. Secrets must be independent and must not contain each other.
3. Set spending and rate limits with each provider, then deploy. Open **Models & APIs** → **China APIs** and enter your URL (such as `https://gateway.example.com/v1`) and `GATEWAY_TOKEN` to load all configured models. Choose **Remember this gateway for 30 days** only on a trusted device. When every selected model comes from a remembered gateway, reloading attempts to restore your selection and budget without sending any tasks.
4. Check the list, then send a short, non-sensitive task to each provider. Refreshing reads the server's allowlist without verifying provider access. Once two models work, select both to test collaboration. A single task can generate multiple billable calls.

## Model selection

| Provider and API reference | Server secret | Example model list on the server | ID shown in the web app |
| --- | --- | --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/) | `DEEPSEEK_API_KEY` | `DEEPSEEK_MODELS=deepseek-flash` | `deepseek/deepseek-flash` |
| [Doubao · Volcengine Ark, Beijing](https://docs.volcengine.com/docs/ark/chat-api?lang=zh) | `DOUBAO_API_KEY` | `DOUBAO_MODELS=doubao-seed-2-2-turbo-261215` | `doubao/doubao-seed-2-2-turbo-261215` |
| [Kimi · mainland China](https://platform.kimi.com/docs/api/chat) | `KIMI_API_KEY` | `KIMI_MODELS=kimi-k3.1-pro` | `kimi/kimi-k3.1-pro` |

- Replace examples with raw IDs enabled on your account. Doubao also accepts an `ep-…` endpoint ID. Each list accepts up to 32 unique, case-sensitive IDs separated by commas. Omit slashes for built-in providers. The gateway adds the provider prefix. The resulting ID must fit in 256 characters.
- The three destinations are fixed to `https://api.deepseek.com`, `https://ark.cn-beijing.volces.com/api/v3` and `https://api.moonshot.cn/v1` respectively. Only the chosen provider receives its key and raw ID at `/chat/completions`. The gateway never retries, follows redirects or switches providers after a failure.
- The original generic upstream still works alone or alongside built-in providers. Set `UPSTREAM_BASE_URL` (such as `https://api.example.com/v1`), `UPSTREAM_API_KEY` and `MODELS` (such as `model-a,provider/model-b`) together. IDs stay unchanged. In mixed deployments, avoid the reserved prefixes `deepseek/`, `doubao/` and `kimi/`. Partial or conflicting settings disable the entire gateway.

## Usage, access and maintenance

- `MAX_INPUT_BYTES` limits each UTF-8 request body to 131072 bytes by default, up to 1048576. `MAX_OUTPUT_TOKENS` caps the requested output per call at 4096 by default, up to 32768. Stay within this setting in the web app. DeepSeek and generic routes use `max_tokens`. Doubao and Kimi use `max_completion_tokens`. Choose models supporting the corresponding field and streaming chat.
- Only `GET /v1/models`, `POST /v1/chat/completions` and matching CORS preflights are accepted. Each call carries a single user text message. Collaborative prompts may include earlier replies. The gateway requests `stream_options.include_usage` and reads usage from either the final answer chunk or a separate statistics chunk. Check each provider's bill for actual charges.
- The upstream must return `text/event-stream` with reply text, a finish reason and `[DONE]`. Limits are 120 seconds, 8 MiB of streamed data and 64000 UTF-16 code units of reply text. Interrupted or oversized replies may still incur charges. Check permissions, region, model IDs, available credit and budgets if a call fails.
- Anyone with the gateway token can access every configured model. Removing the browser connection does not revoke the token. If a device is lost or the token is exposed, replace `GATEWAY_TOKEN` on the server, redeploy and reconnect trusted devices. If a provider key is exposed, revoke it with the provider, replace that Secret and redeploy.
- Other paths on the same domain share an origin. Use a dedicated frontend origin for sensitive work. The example stores no tasks and writes no logs. Both the host and providers still process requests. Review logging and retention on both sides. This personal gateway has no cumulative spending controls, user management or rate limiting.

Run `node --test test/pages-gateway.test.mjs` from the repository root for offline checks with simulated providers. These tests neither deploy the gateway nor consume model credits.
