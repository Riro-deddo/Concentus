// Translate app-owned messages at the display boundary so older local services
// and stored error records remain compatible. Do not translate model output.
export const englishMessages = {
  '其他服务更改了网络设置。请重新读取并核对后保存。':
    'Another service changed the network settings. Reload, review and save them.',
  '请核对并保存已重新读取的网络设置。': 'Review and save the reloaded network settings.',
  '此处不能使用模型或评分服务的密钥。请核对接收方。':
    'This field cannot use an API or ratings key. Check the intended recipient.',
  '此处不能使用评分服务的密钥。请核对接收方。':
    'This field cannot use a ratings key. Check the intended recipient.',
  '此密钥已用于其他模型连接。请核对目标服务并重新输入。':
    'Another provider already uses this key. Check the destination, then re-enter the key.',
  '请使用独立的 Artificial Analysis 评分密钥。': 'Use a separate Artificial Analysis ratings key.',
  '后台联网设置已更改或无法读取，自动同步已暂停。请核对后重新保存。':
    'Background settings changed or could not be read. Automatic sync is paused. Review and save your choices.',
  '无法保存后台联网设置，本次会话已暂停自动同步。':
    'Background settings could not be saved. Automatic sync is paused for this session.',
  '模型 API 设置无效。': 'Invalid API settings.',
  '请为当前 HTTPS 代理重新输入独立的用户名和密码。': 'Enter separate credentials for this HTTPS proxy again.',
  '请先配置 API Key。': 'Set up an API key first.',
  '模型 API 连接已变化，请刷新后重新确认。': 'The API connection changed. Refresh and confirm again.',
  '模型 API 已暂停。请在高级设置中恢复后重新确认任务。':
    'API paused. Resume in Advanced settings and confirm again.',
  '模型 API 仍在等待期内，请在高级设置查看剩余时间。':
    'Rate limited. Check the wait time in Advanced settings.',
  '无法读取模型 API 网络设置。请修复设置或手动关闭代理。':
    'Unreadable API settings. Repair or clear the proxy.',
  '无法连接到你配置的代理。任务已保留，请检查设置或关闭代理后重新发送。':
    'Proxy unavailable. Your work is saved. Check settings or disable the proxy before resending.',
  '代理认证失败，请核对代理用户名和密码。': 'Proxy authentication failed. Check your credentials.',
  '无法验证代理证书，任务未提交。': 'Proxy certificate verification failed. Task not sent.',
  '无法验证模型 API 证书，任务未提交。': 'Provider certificate verification failed. Task not sent.',
  '模型 API 返回了重定向，已停止请求。': 'Blocked a redirect from the provider.',
  '无法连接到模型 API。请先核对请求状态，再决定是否重试。':
    'API unavailable. Check your last request before retrying.',
  'API Key 验证失败，已移除本机密钥。': 'API key rejected and removed locally.',
  '请核对 API 账单和账户额度，再手动恢复连接。': 'Check billing and credits before resuming.',
  '模型 API 拒绝了请求。请核对权限，再手动恢复连接。': 'Request denied. Check permissions before resuming.',
  '请求过于频繁，模型 API 已限流。等待期结束后请手动重试。':
    'Rate limited. Retry manually after the cooldown.',
  '模型 API 费用达到上限，请核对预算后手动恢复连接。':
    'Spending limit reached. Review your budget before resuming.',
  '未能查询模型列表。': 'Unable to list models.',
  '离线模式下无法连接模型 API。': 'Model APIs are offline.',
  '模型 API 请求已中断，可能已计费。请核对已收到的内容再重试。':
    'API response interrupted. Review the partial answer before retrying. Charges may apply.',
  '请指定待恢复的接力。': 'Select an unfinished relay to resume.',
  '接力存档无效或过大，请从历史记录导出正文。':
    'This checkpoint is invalid or too large. Export the text from History.',
  '匿名互评需要不同的模型，请更换重复的型号。':
    'Blind review requires different models. Replace the duplicate selection.',
  '匿名互评仅支持一轮非实时讨论。': 'Blind review requires exactly one non-live round.',
  '请选择匿名互评。': 'Select blind review.',
  '模型回复流中断，请重试。': 'The response stream was interrupted. Try again.',
  '模型服务返回了无效的数据。': 'The model service returned invalid data.',
  '模型回复超过 1 MiB，请缩短任务。': 'The response is over 1 MiB. Shorten the task.',
  '模型服务未能完成请求，请检查权限和额度。': 'The request failed. Check permissions and usage limits.',
  目录过大: 'Directory too large',
  响应异常: 'Unexpected response',
  评测分页不完整: 'Incomplete benchmark pages',
  未获取到完整榜单: 'The rankings are incomplete',
  '本地缓存写入失败，本次更新仅在内存中有效。':
    'Could not write the local cache. This update is available in memory only.',
  '公开评分不完整，已保留匹配版本的上次评分。':
    'Public scores are incomplete. Previous scores were retained for matching versions.',
  'OpenRouter 暂不可用，已使用 GitHub 备用目录。备用目录不提供评分。':
    'OpenRouter is unavailable. The backup GitHub directory does not include scores.',
  '公开目录无法更新，已保留现有模型。':
    'The public directory could not be updated. Existing models were kept.',
  请检查密钥和权限: 'check your key and permissions',
  请求达到限额: 'rate limit reached',
  数据暂不可用: 'data unavailable',
  '账号模型发现失败。': 'Could not retrieve account models.',
  '同步未完成，稍后会重试。': 'Sync incomplete. Concentus will try again later.',
  '已禁用联网更新。': 'Online updates are disabled.',
  '无效的更新操作。': 'Invalid update action.',
  '更新参数不正确。': 'Invalid update settings.',
  '正在同步，请稍后再修改设置。': 'Sync in progress. Wait for it to finish before changing settings.',
  '后台联网设置已更改，本次同步已停止。': 'Background access changed. Sync stopped.',
  '本次目录同步已结束，请刷新状态。': 'This catalog sync has ended. Refresh the status.',
  '本次目录同步已停止。': 'Catalog sync stopped.',
  '请检查自动更新选项。': 'Check your automatic update settings.',
  '请输入有效的 Artificial Analysis API Key。': 'Enter a valid Artificial Analysis API key.',
  '刚刚检查过更新，请稍后再试。': 'Updates were checked recently. Try again later.',
  '无法读取本地缓存，已使用内置目录。': 'Could not read the local cache. Using the built-in directory.',
  '请求未被接受，请检查模型 ID 和文本长度。': 'Request rejected. Check the model ID and text length.',
  'API Key 未通过验证，已移除。请检查密钥和所属地域。': 'Invalid API key removed. Check the key and region.',
  '账户额度不足，请检查服务商的余额和计费设置。':
    'Insufficient credit. Check your provider balance and billing settings.',
  '没有调用权限，请检查模型授权、地域和套餐。': 'Access denied. Check model access, region and plan.',
  '找不到模型，请检查模型 ID 或推理接入点。': 'Model not found. Check the model ID or inference endpoint.',
  '请求过于频繁或额度已用完，请在服务商控制台查看。':
    'Rate limit or quota reached. Check the provider dashboard.',
  '读取模型回复时连接中断。': 'The connection dropped while reading the reply.',
  '需要 API Key': 'API key required',
  已成功调用: 'Successfully used',
  首次执行时验证密钥: 'Key verified on first use',
  '此来源不支持查询模型列表。': 'This provider does not support listing models.',
  '请选择模型来源。': 'Choose a provider.',
  '连接参数不正确，请选择对应的认证方式。':
    'Invalid connection settings. Choose the matching sign-in method.',
  '此来源不支持密钥连接。': 'This provider does not support API keys.',
  '请输入完整的 API Key，不能包含空格或换行。': 'Enter the complete API key without spaces or line breaks.',
  '请指定有效的模型 ID 或接入点 ID。': 'Enter a valid model or endpoint ID.',
  '此来源不支持断开连接。': 'This provider cannot be disconnected here.',
  '请先到「模型连接」配置 API Key。': 'Set up an API key in Connections first.',
  '无法连接到模型服务，请检查网络。': 'Unable to reach the model service. Check your network.',
  '模型列表格式无效。': 'Invalid model list.',
  '模型列表过大，请稍后重试。': 'The model list is too large. Try again later.',
  '账号无权查询模型列表，请检查密钥和权限。': 'This account cannot list models. Check key permissions.',
  '模型列表查询过于频繁，请稍后重试。': 'Too many requests for the model list. Try later.',
  '服务商暂时无法提供模型列表。': 'The model list is temporarily unavailable.',
  '模型列表查询超时。': 'Listing models timed out.',
  '无法读取模型列表，请检查网络。': 'Unable to load the model list. Check your network.',
  '接力内容无效或过长，请缩短上一棒的回答。': 'Invalid or oversized handoff. Shorten the previous reply.',
  '请输入 1 到 12000 个字符。': 'Enter 1 to 12,000 characters.',
  '执行模式无效。': 'Invalid mode.',
  '请选择一个模型。': 'Choose one model.',
  '请至少选择 2 个模型。': 'Select at least two models.',
  '请选择中文或英文。': 'Choose Chinese or English.',
  '请选择参与本次协作的主模型和检验模型。': 'Choose a lead and reviewer from the participants.',
  '实时讨论需要设置每人 1 至 3 次回应。': 'Allow one to three replies per model for live discussion.',
  '每棒输出预算应为 256 至 32768 个 Token 的整数。': 'Use a whole number from 256 to 32,768 tokens per leg.',
  '不支持这个客户端。': 'Unsupported client.',
  '模型 ID 格式无效。': 'Invalid model ID.',
  '请指定模型 ID。': 'Enter a model ID.',
  '每一步的要求最多 1000 个字符。': 'Each instruction is limited to 1,000 characters.',
  '等待模型超时，请缩短任务后重试。': 'The model timed out. Shorten the task and try again.',
  '模型调用失败。': 'Model call failed.',
  '模型数据格式无效。': 'Invalid model data.',
  '目录中没有可识别的文本模型。': 'No text models found in the directory.',
  '缺少有效的智能指数版本。': 'Missing or invalid Intelligence Index version.',
  '未获取到有效的智能指数。': 'No valid Intelligence Index scores found.',
  '请求太大。': 'Request too large.',
  '请求内容无效。': 'Invalid request.',
  '请从本机服务地址访问。': 'Use the local service address.',
  '请先运行 npm run build。': 'Run npm run build first.',
  '无效的客户端。': 'Invalid client.',
  '检测失败，请稍后刷新。': 'Detection failed. Refresh and try again.',
  '地址无效。': 'Invalid address.',
  '来源或内容类型不正确。': 'Invalid origin or content type.',
  '请指定实时讨论的调用预算。': 'Set a call budget for live discussion.',
  '请选择实时讨论。': 'Choose live discussion.',
  '请选择讨论轮数。': 'Select the number of discussion rounds.',
  '请选择协作方式。': 'Choose a collaboration mode.',
  '请提交非空且不超过 1 MiB 的回复。': 'Enter a nonempty reply of up to 1 MiB.',
  '此步骤已结束。': 'This step is already closed.',
  '刷新参数无效。': 'Invalid refresh options.',
  '客户端安装参数无效。': 'Invalid client setup options.',
  '请刷新客户端状态后再试。': 'Refresh the client list and try again.',
  '请稍后再试。': 'Try again later.',
  '无法启动登录，请检查客户端和终端是否可用。': 'Cannot start sign-in. Check the client and terminal.',
  '请重新验证 Qwen 订阅，或在客户端里明确选用已有配置。':
    'Verify your Qwen subscription again or choose the existing CLI configuration in Clients.',
  '请重新选择当前 Qwen 账号已验证的模型。': 'Select a verified model for the current Qwen account.',
  '本机正在处理其他请求，请稍后再试。': 'The local service is busy. Try again shortly.',
  '无法更新模型库。': 'Could not update the model library.',
  '登录尝试过于频繁，请等几秒后重试。': 'Too many sign-in attempts. Wait a few seconds and try again.',
  '连接操作失败，请检查账号和服务状态。': 'Connection failed. Check the account and service.',
  '请重新构建或升级应用以启用图标同步。': 'Rebuild or upgrade the app to sync logos.',
  '图标缓存损坏，联网更新时会重新获取。':
    'The logo cache is damaged. Logos will be downloaded again on the next sync.',
  '图标缓存写入失败，本次更新仅在内存中有效。':
    'Could not write the logo cache. This update is available in memory only.',
  '本次图标更新失败，保留已有图标。': 'Logo update failed. Existing logos were kept.',
  目录数据不完整: 'Incomplete directory data',
  '没有空闲的交互终端。': 'No interactive terminal available.',
  'Open WebUI 响应过大。': 'Open WebUI response too large.',
  'Open WebUI 响应格式无效，请检查本机服务。': 'Invalid Open WebUI response. Check the local service.',
  'CONCENTUS_WEBUI_PORT 必须是 1 到 65535 的端口号。': 'CONCENTUS_WEBUI_PORT must be between 1 and 65535.',
  '已拒绝 Open WebUI 的重定向。': 'Open WebUI redirect blocked.',
  '登录被拒绝，请确认本机 Open WebUI 允许密码登录和 Bearer 会话。':
    'Sign-in rejected. Enable password access and bearer sessions in Open WebUI.',
  'Open WebUI 登录失败，请检查邮箱和密码。': 'Open WebUI sign-in failed. Check the email and password.',
  'Open WebUI 会话已失效，请重新登录。': 'Open WebUI session is no longer valid. Sign in again.',
  'Open WebUI 请求失败，请检查本机服务和账号权限。':
    'Open WebUI request failed. Check the local service and account permissions.',
  'Open WebUI 请求已取消。': 'Open WebUI request canceled.',
  'Open WebUI 请求超时。': 'Open WebUI request timed out.',
  '无法连接本机 Open WebUI，请检查服务和端口。': 'Cannot reach Open WebUI. Check the local service and port.',
  '已连接本机 Open WebUI，短期会话到期后需重新登录。':
    'Connected to local Open WebUI. Sign in again when the session expires.',
  '使用本机 Open WebUI 的邮箱和密码登录。': 'Use your local Open WebUI email and password.',
  'Open WebUI 会话已过期，请重新登录。': 'Open WebUI session expired. Sign in again.',
  'Open WebUI 模型列表格式无效。': 'Invalid Open WebUI model list.',
  '无法刷新 Open WebUI 模型列表，请检查服务和账号权限。':
    'Cannot refresh Open WebUI models. Check the service and account permissions.',
  '请仅填写 Open WebUI 邮箱和密码。': 'Enter only your Open WebUI email and password.',
  '此账号需要双因素认证，暂不支持直接登录。':
    'Direct sign-in is unavailable for accounts that require two-factor authentication.',
  'Open WebUI 未返回有效的会话令牌，请确认已允许 Bearer 会话。暂不支持双因素认证。':
    'Open WebUI returned no valid session token. Check that bearer sessions are enabled. Two-factor authentication is unsupported.',
  '没有可用模型，请先在 Open WebUI 配置模型并检查账号权限。':
    'No models available. Configure models in Open WebUI and check permissions.',
  'Open WebUI 登录已取消。': 'Open WebUI sign-in canceled.',
  'Open WebUI 登录失败，请检查本机服务。': 'Open WebUI sign-in failed. Check the local service.',
  '请先登录本机 Open WebUI。': 'Sign in to local Open WebUI first.',
  '请选择 Open WebUI 列表中的可用模型。': 'Choose an available model from Open WebUI.',
  '华为云响应过大，请缩短任务。': 'Huawei Cloud response too large. Shorten the task.',
  '华为云响应格式无效。': 'Invalid Huawei Cloud response.',
  华为云盘古: 'Huawei Cloud Pangu',
  '本次会话已成功调用该部署。': 'This deployment was used successfully in this session.',
  'IAM 已登录，调用时验证部署权限。': 'Signed in to IAM. Deployment access will be checked on first use.',
  '使用西南-贵阳一的专用 IAM 子用户和盘古部署 ID。':
    'Use a dedicated IAM sub-user and a Pangu deployment ID in CN Southwest (Guiyang 1).',
  '已拒绝华为云重定向。': 'Huawei Cloud redirect blocked.',
  '华为云请求过于频繁，请稍后再试。': 'Too many Huawei Cloud requests. Try again later.',
  'IAM 登录失败，请核对账号名、子用户名和密码。暂不支持需要 MFA 的 API 登录。':
    'IAM sign-in failed. Check the account, username and password. API sign-in with MFA is unsupported.',
  '华为云会话已失效，请重新登录。': 'Huawei Cloud session is invalid. Sign in again.',
  '盘古调用失败，请检查部署 ID、推理权限和任务长度。':
    'Pangu request failed. Check deployment ID, inference permissions and task length.',
  '华为云请求已取消。': 'Huawei Cloud request canceled.',
  '华为云请求超时，请稍后再试。': 'Huawei Cloud request timed out. Try again later.',
  '无法连接华为云，请检查网络。': 'Unable to reach Huawei Cloud. Check your network.',
  '请使用专用的低权限 IAM 子用户，填写所属账号名、子用户名和密码。':
    'Use a dedicated IAM user with minimal privileges. Enter its parent account name, username and password.',
  '请填写盘古部署 ID，仅支持字母、数字、下划线和连字符，以字母或数字开头。':
    'Enter a Pangu deployment ID starting with a letter or number. Only letters, numbers, underscores and hyphens are allowed.',
  '华为云登录已取消。': 'Huawei Cloud sign-in canceled.',
  '暂不支持需要 MFA 的 API 登录。': 'API sign-in with MFA is unsupported.',
  'IAM 未返回有效的项目令牌，请检查子用户和西南-贵阳一的项目权限。':
    'IAM returned no valid project token. Check user permissions in CN Southwest (Guiyang 1).',
  '华为云令牌已过期，请重新登录。': 'Huawei Cloud token expired. Sign in again.',
  '请先登录华为云盘古。': 'Sign in to Huawei Cloud Pangu first.',
  '请选择当前会话绑定的盘古部署 ID。': 'Choose the deployment ID linked to this Pangu session.',
  '盘古任务不能为空或超过 1 MiB。': 'A Pangu task must be nonempty and no larger than 1 MiB.',
  '盘古未返回有效文本，请检查模型和任务内容。': 'Pangu did not return text. Check the model and task.',
  '模型回复被截断，请缩短任务后重试。': 'The reply was cut off. Shorten the task and try again.',
  '服务商拒绝了请求，请检查任务内容。': 'The provider rejected this task. Check its content.',
  '模型未完成任务，请重试。': 'The model did not finish the task. Try again.',
  '服务商拒绝了请求，请检查权限、额度和任务内容。':
    'The provider rejected the request. Check permissions, quota and task content.',
  'Open WebUI 未返回有效文本。': 'Open WebUI returned no valid text.',
  '服务商未返回可用的文本，请检查模型 ID 和调用权限。':
    'No usable text returned. Check the model ID and permissions.',
  'qwen，进入后输入 /auth': 'qwen, then enter /auth',
  已检测到客户端登录状态: 'Client sign-in detected',
  '已安装，登录状态待确认。': 'Installed. Sign-in not yet verified.',
  'Ollama 请求失败，请检查模型与本地服务。': 'Ollama request failed. Check the model and local service.',
  'Ollama 输出超过 1 MiB。': 'Ollama output exceeds 1 MiB.',
  '请先用 ollama pull 下载本地模型': 'Download models with ollama pull first.',
  '未连接到本机 Ollama 服务': 'Local Ollama service unavailable',
  '此来源不支持客户端登录。': 'This provider does not support client sign-in.',
  'Codex 未完成任务，请检查客户端版本、登录状态、模型和额度。':
    'Codex did not complete the task. Check the client version, sign-in, model and quota.',
  '请升级 Qwen Code 至支持安全模式和工具调用上限的版本。':
    'Update Qwen Code to a version supporting safe mode and tool call limits.',
  '模型没有返回文本。': 'The model returned no text.',
  'Qwen Code 未完成任务，请缩短任务或改为无需调用工具的请求。':
    'Qwen Code did not finish. Shorten the task or request a text-only answer.',
  'Antigravity 未完成任务，请检查模型与账户额度。': 'Antigravity did not finish. Check the model and quota.',
  '模型名称无效。': 'Invalid model name.',
  '请输入任务内容。': 'Enter a task.',
  '请选择 Ollama 中已下载的本地模型。': 'Select a downloaded Ollama model.',
  'Ollama 未完成任务，请检查模型与本地服务。': 'Ollama did not finish. Check the model and local service.',
  'Ollama 回复被截断，请缩短任务后重试。': 'Ollama reply truncated. Shorten the task and try again.',
  '不支持该模型来源。': 'Unsupported model provider.',
  '无法调用模型，请确认客户端版本、登录状态和服务连接。':
    'Cannot call this model. Check the client version, sign-in and service.',
  '未收到完整回复。': 'No complete reply received.',
  '仅实时讨论可设置总调用预算。': 'Call budgets are available only in live discussion.',
  今天: 'Today',
  昨天: 'Yesterday',
  更早: 'Earlier',
  '请选择有效的选模策略。': 'Choose a valid selection strategy.',
  '请填写非负的 OpenRouter 单价上限。': 'Enter a nonnegative OpenRouter price cap.',
  '未找到可用的同系列版本，请检查当前模型、账号权限或改用固定版本。':
    'No accessible version in this family. Check model access or choose a fixed version.',
  '未找到限价内有评分且报价完整的模型，请检查 OpenRouter 连接或调整上限。':
    'No scored model with complete pricing fits the budget. Check OpenRouter or raise the cap.',
  '没有可用且有评分的国内直连模型，请先配置国内 API。':
    'No scored China-based model available directly. Set up a provider API first.',
  '没有可用且有评分的模型，请检查账号连接和榜单更新。':
    'No scored model available. Check account connections and ranking updates.',
  模型接力: 'Relay',
  并行协作: 'Team',
  并行对比: 'Compare',
  '请重新选择有效的模型。': 'Select a valid model again.',
  '请检查选模策略。': 'Check the model selection strategy.',
  '组合记录无效。': 'Invalid preset.',
  '组合名称需为 1 到 48 个字符。': 'Use 1 to 48 characters for the preset name.',
  '任务描述最多 12000 个字符。': 'Tasks can contain up to 12,000 characters.',
  '请至少选择两个模型。': 'Select at least two models.',
  '请选择有效的主模型和检验模型。': 'Choose a valid lead model and reviewer.',
  '讨论轮数应为 0 至 3 的整数。': 'Use a whole number from 0 to 3 for discussion rounds.',
  '请重新选择讨论方式。': 'Select a discussion mode.',
  '请重新选择参与模型。': 'Choose the participating models again.',
  '请重启新版服务以便设置每棒的 Token 上限。': 'Restart the updated service to set the token limit per leg.',
  '没有收到手动提交的回复。': 'No manual reply received.',
  '未能接收手动提交的回复。': 'Unable to receive the manual reply.',
  '服务连接已中断。': 'Disconnected from the local service.',
  '使用 DeepSeek 开放平台的 API Key，请确认账户有可用余额。':
    'Use a DeepSeek Platform API key and check your balance.',
  '智谱 GLM': 'Zhipu GLM',
  '请创建「模型标准 API」密钥，个人或团队套餐密钥不通用。':
    'Create a standard model API key. Personal and team plan keys are not compatible.',
  '使用 Kimi API 开放平台创建的 API Key，请确认已开通所选模型。':
    'Use a Kimi platform API key. Check that you have access to the selected model.',
  通义千问: 'Qwen',
  '使用阿里云百炼北京地域的按量付费 API Key，套餐专用密钥不通用。':
    'Use a pay-as-you-go API key for the Beijing region of Alibaba Cloud Model Studio. Plan-specific keys are not compatible.',
  豆包: 'Doubao',
  '使用火山方舟北京地域 API Key，填写已开通的模型 ID 或 ep- 开头的接入点 ID。':
    'Use a Volcengine Ark API key for Beijing. Enter an enabled model ID or an endpoint ID starting with ep-.',
  硅基流动: 'SiliconFlow',
  '使用硅基流动中国站 API Key，模型 ID 请保留发布者前缀和大小写。':
    'Use a SiliconFlow China API key. Keep the publisher prefix and capitalization in the model ID.',
  腾讯混元: 'Tencent Hunyuan',
  '使用腾讯云 TokenHub 新建的 API Key，旧版混元密钥需重新申请。':
    'Create a Tencent Cloud TokenHub API key. Older Hunyuan keys need to be replaced.',
  百度千帆: 'Baidu Qianfan',
  '选择千帆 ModelBuilder 创建 API Key，并授权对应的 V2 应用。':
    'Create a Qianfan ModelBuilder API key and authorize the corresponding V2 app.',
  '使用 MiniMax 国内开放平台「接口密钥」页面创建的按量付费 API Key。':
    'Create a pay-as-you-go API key on the MiniMax China developer platform.',
  阶跃星辰: 'StepFun',
  '在阶跃星辰开放平台创建 API Key，并开通 Step 5。': 'Create a StepFun API key and enable Step 5.',
  '百灵 Ling': 'Ling',
  '请在百灵开放平台创建 API 令牌。模型 ID 区分大小写。':
    'Generate an API token on the Ling platform. Model IDs are case-sensitive.',
  '使用 OpenAI 平台项目的 API Key。也可在榜单选择本机已登录的 Codex，具体模型权限取决于套餐。':
    'Use an OpenAI project API key or select a signed-in Codex client in the rankings. Model access depends on your plan.',
  '使用 Claude Console 中单个工作区的 API Key。模型权限取决于账号和组织设置。':
    'Use a key from one Claude Console workspace. Access depends on account and organization settings.',
  '使用 Google AI Studio 中已开通 Gemini API 的项目密钥。':
    'Use a Google AI Studio project key with the Gemini API enabled.',
  '使用 Meta Model API Key。Muse Wonder Full 仅在 Muse Code 特定订阅内提供，需手动回填。':
    'Use a Meta Model API key. Muse Wonder Full requires a qualifying Muse Code subscription and manual replies.',
  '使用 SubQ API Key。Savant 1.5 需要提前体验权限，请先核对控制台中可用的版本。':
    'Use a SubQ API key. Savant 1.5 requires early access. Check the available version in the console.',
  '在 Mistral Studio 生成 API Key，并确认账号可以使用所选预览模型。':
    'Create an API key in Mistral Studio and check access to the selected preview model.',
  '使用美国西部（俄勒冈）us-west-2 地域的 Bedrock API Key。Ergo 使用全球跨区域推理，数据可能在其他区域处理。':
    'Use a Bedrock API key for US West (Oregon), us-west-2. Ergo uses global cross-region inference, which can process data in other regions.',
  '使用 xAI 开发者控制台为团队创建的 API Key。':
    'Use an API key generated for your team in the xAI developer console.',
  '第三方聚合服务。所选任务将经 OpenRouter 转发至模型供应商，按该平台的价格与数据政策处理。仅填写 OpenRouter 的密钥。':
    'OpenRouter forwards tasks to third-party model providers. Its pricing and data policies apply. Enter only an OpenRouter key.',
  网页版: 'Web',
  账号登录: 'Account sign-in',
  本机客户端: 'Local clients',
  账号: 'Accounts',
  客户端: 'Clients',
  '模型 API': 'Model API',
  '智谱 · Z.ai': 'Zhipu · Z.ai',
  '实时讨论需设置每个模型回应 1 至 3 次。': 'Allow one to three replies per model for live discussion.',
  '请从参与模型中选择主模型和检验模型。': 'Choose a lead and reviewer from the participants.',
  '请指定 256 至 32768 的接力 Token 预算。': 'Use a whole number from 256 to 32,768 tokens per leg.',
  '模型回复被截断。': 'The model reply was cut off.',
  '已手动停止。': 'Stopped manually.',
  '本机服务需要更新，请重新运行新版 start.cmd。': 'Restart the updated service with start.cmd.',
  'Artificial Analysis 同步失败，请检查密钥和权限。保留上次结果或使用公开评分。':
    'Artificial Analysis sync failed. Check your key and permissions. Previous results or public scores are shown.',
  'Artificial Analysis 同步失败，请求达到限额。保留上次结果或使用公开评分。':
    'Artificial Analysis sync failed. Rate limit reached. Previous results or public scores are shown.',
  'Artificial Analysis 同步失败，数据暂不可用。保留上次结果或使用公开评分。':
    'Artificial Analysis sync failed. Data unavailable. Previous results or public scores are shown.',
}

function command(name) {
  return name === 'qwen，进入后输入 /auth' ? 'qwen, then enter /auth' : name
}

export const englishPatterns = [
  [
    /^总调用预算至少为 (\d+) 次，含开场、每份提案和最终检验。请填写整数或留空自动计算。$/,
    'Allow at least $1 calls for the opening, proposals and review. Enter a whole number or leave it blank for automatic budgeting.',
  ],
  [/^未检测到 (.+) 客户端$/, '$1 is not installed'],
  [/^请在「模型连接」中登录 (.+)$/, 'Sign in to $1 in Connections'],
  [/^发现 (\d+) 个本地模型$/, (_, count) => (count === '1' ? '1 local model' : count + ' local models')],
  [/^模型服务请求失败，状态码 (\d+)。$/, 'Model request failed with HTTP status $1.'],
  [/^模型输出超过 ([\d.]+) MiB，请缩短任务。$/, 'Model output exceeds $1 MiB. Shorten the task.'],
  [/^请在终端运行 (.+) 登录。$/, (_, name) => 'To sign in, run ' + command(name) + ' in a terminal.'],
  [
    /^无法打开登录窗口，请在终端运行 (.+)。$/,
    (_, name) => 'Could not open the sign-in window. In a terminal, run ' + command(name) + '.',
  ],
  [/^未找到 (.+)，请先安装官方客户端。$/, '$1 not found. Install the official client first.'],
  [/^未找到 (.+)，请安装后刷新连接。$/, '$1 not found. Install it and refresh Connections.'],
  [
    /^(.+) 运行失败，请在「模型连接」检查登录状态，并核对版本、模型和额度。$/,
    '$1 failed. Check the client version, sign-in, model and quota in Connections.',
  ],
]
