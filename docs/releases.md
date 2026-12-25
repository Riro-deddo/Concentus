# 发布 Concentus

## 版本号约定

后续发布默认沿用 `0.33.x`，每次只递增最后一位。例如，`0.33.9` 之后是 `0.33.10`。修复问题、优化性能、调整界面和增加不改变现有操作方式的功能都遵循这条规则。

只有当更新从根本上改变用户完成核心任务的方式时，才考虑新的次版本。从 `0.33.0` 起，自动模式会按任务选择参与者，讨论模式先独立作答，再核对分歧和修订。从 `0.32.0` 起，四种模式都能先选资料、指定接收模型和使用任务留言板，再从任务进入项目。从 `0.31.0` 起，可以直接在项目中留言，让不同时间可用的模型接续处理未读消息。成员、决定和未读进度跨任务保存，模型调用需要对新的会话单独授权。

## 默认流程

不需要证书、Apple 账号、付费签名服务或个人访问令牌。GitHub Actions 在独立的发布任务中使用仓库自动提供的短期令牌。需要仓库允许 Actions 写入发布内容。

1. 同步更新 `package.json` 和 `package-lock.json` 的版本。可以运行 `npm version patch --no-git-tag-version` 递增补丁版本。可选的中英文更新说明放在 `docs/releases/vX.Y.Z.md`，未提供时仍会生成下载链接和签名状态。
2. 将待发布的提交合入并推送到 `main`。在该提交上创建和推送一个匹配版本的标签。例如，发布 `0.30.2` 时使用 `git tag v0.30.2` 和 `git push origin refs/tags/v0.30.2`。每次使用新版本号。请勿移动已发布的标签。
3. 在 **Actions → Desktop release** 查看构建和验证结果。手动点击 **Run workflow** 可以在主分支试运行，无论仓库的签名设置如何，手动试运行都不使用正式证书，也不发布。

工作流会检查版本、标签和提交。Windows 在干净的测试机上验证便携版与安装版，检查覆盖升级、卸载和用户文件保留。macOS 在 Apple 芯片和 Intel Mac 上安装同一份 DMG。浏览器版从受 Git 跟踪的文件和构建后的前端打包，解压后检查启动文件并运行工作区测试。

从 v0.30.1 起，Windows 两种包和 Mac 两种架构分别用独立的临时配置连续启动三次。首次在协作任务中断前回放更早的本地副本，第二次核对实际复用的步骤，再次中断时不注入故障。第三次核对两次保存的正文、续跑关系和新生成的最终结果。测试使用离线演练，不调用真实模型。

[Pull request checks](../.github/workflows/check.yml) 对普通 PR 和手动运行使用只读权限。工作流构建前端，运行单元测试，并在隔离的 Chrome 中切换任务、恢复草稿、检查长回答选段和清除操作。测试使用本机模拟数据，不需要发布密钥。发布前再对同一提交试运行 Desktop release，核对 Windows 和两种 Mac 的包内测试及原生启动结果。

从 v0.26.0 起，Windows 和两种架构的 Mac 都使用包内的 Node.js 及更新模块运行[断流测试](../test/update-resume.test.mjs)。测试服务器在客户端写入部分内容后断开连接，随后检查自动重试使用的字节位置、完整文件和安装交接。这个测试只访问本机。发布后可用上一版的更新器检查公开清单和安装包，首次下载 v0.26.0 的行为仍取决于上一版。

构建、测试和安装检查通过后，发布任务下载这次构建的四个包，签署客户端更新清单并生成 `SHA256SUMS.txt`。只有附件的名称、数量、大小和 GitHub 记录的 SHA-256 全部匹配，且远端标签仍指向这次提交，才会将草稿公开。发布任务不会安装项目依赖或执行安装包。

## v0.28.0 起的客户端安装检查

工作台按需下载六款工具的官方组件。[安装清单](../server/client-packages.json) 按平台固定下载地址、版本、字节数和哈希值，独立于 Concentus 自身的更新签名清单。

- 用 `node scripts/refresh-client-packages.mjs --offline` 检查本地清单。去掉 `--offline` 可对照官方元数据。检查包内入口和版本差异后，用 `--write` 更新清单并复核变更。
- Windows x64 和两种 Mac 的发布流程使用包内 Node.js 运行[隔离安装检查](../scripts/check-client-setup.mjs)。脚本会下载、校验并安装六款工具，检查版本输出和同一会话中的识别结果。请为 Ollama 本机服务留出端口 `11434`。无需下载模型或授权真实账号。

## 从 v0.23.0 开始的更新签名

发布时会额外上传 `Concentus-update.json`，包含版本、双语更新说明、三个桌面包的大小和 SHA-256 以及 Ed25519 签名。更新说明取自对应版本 Markdown 的前两个二级标题及其正文，分别使用中文、英文。浏览器版不自动安装。更新客户端只接受固定仓库中高于当前版本的正式版本。

更新签名独立于 Windows 证书和 Apple 公证，无需付费证书。发布密钥 `CONCENTUS_UPDATE_KEY`（Ed25519 PKCS#8 PEM）仅保存在 `concentus-updates` 环境，限制为发布标签。仓库中仅有 `shared/update-key.json` 的公钥。密钥缺失或不匹配时禁止发布。保护发布标签和签名工作流，切勿将私钥提交到仓库、日志或测试包。

保留此环境及密钥。轮换前需先用现有密钥发布信任新公钥的过渡版。若丢失私钥或信任链中断，用户需要重新手动安装可信版本。分支项目需独立配置密钥和固定仓库标识。

## 失败时怎么办

- 网络中断时，在原来的标签运行记录里重新运行失败任务。构建产物保留 5 天，过期后可从同一标签重新运行整个流程。
- 仅允许续传同一提交由 GitHub Actions 创建并带有该版本标记的草稿。不会覆盖已发布版本或接管手动草稿。如有名称冲突，请先人工检查。
- 代码修复使用新的版本和标签。可在 **Windows installer check** 中手动指定已发布的标签，重新检验公开下载的安装程序。

**Client package maintenance** 每天 UTC 04:43 独立检查当前固定地址的分段响应并比较官方元数据。若有变化，就在临时环境生成候选清单，通过 Windows x64 和两种 Mac 的真实安装后输出 `verified-component-change` 补丁。维护者复核后合并。该流程只有读取权限，不发布或替换已安装组件。发布时原生恢复和组件实装分别记录，任一失败都会阻止发布。

## 以后启用正式签名

两个平台可以分别启用。保留默认配置时 Windows 不签名，Mac 使用临时签名且不向 Apple 提交。**先配置受保护的环境、证书和对应权限，再开启仓库变量。** 设置错误、已过期、签名无效或公证失败会中止正式发布。签名状态由工作流写入每个版本的说明。

| 平台 | 仓库变量 | 签名环境 |
| --- | --- | --- |
| Windows | `CONCENTUS_WINDOWS_SIGNING=authenticode`、`CONCENTUS_WINDOWS_THUMBPRINT`、`CONCENTUS_WINDOWS_RUNNER` | `windows-signing`，专用 Windows 签名运行器的单一标签及证书存储区，详见 [Windows 配置](../desktop/windows/SIGNING.md) |
| macOS | `CONCENTUS_MACOS_SIGNING=developer-id` | `macos-signing`，六项密钥放在此环境的 Secrets，详见 [Mac 配置](../desktop/macos/SIGNING.md) |

仅允许受信任的维护者创建和更改发布标签。为签名环境设置允许的发布标签和用于监测的主分支。Windows 签名运行器必须隔离并限制到可信工作流，禁止用其运行公开 PR。不要把长期私钥、证书文件或口令放进项目、仓库变量或聊天记录。若无法提供隔离的运行器，请保留 Windows 无签名模式。

开启对应平台后，**Signing certificate expiry** 每周一检查证书，也可在主分支手动运行。剩余有效期不超过约 30 天时，监测任务会报错提醒，仍有效的证书可以继续发布。请启用 GitHub Actions 失败通知。证书申请、身份核验、续费和密钥轮换仍由维护者处理。

**Client package maintenance** checks pinned sources and official metadata daily at 04:43 UTC. Changes are staged in a disposable runner. The `verified-component-change` patch is available for review after real installations on Windows x64 and both Mac architectures. The read-only workflow cannot publish packages. Both local recovery and external CLI checks must pass for releases.

## Release checklist

Run `node scripts/refresh-client-packages.mjs --offline` to validate the [client package list](../server/client-packages.json). Omit `--offline` to compare official metadata. Review entry points and versions before using `--write`. The [isolated setup check](../scripts/check-client-setup.mjs) downloads all six tools on Windows x64 and both Mac architectures. It needs port `11434` for Ollama, without model weights or account credentials.

Update the package and lockfile versions, merge the commit to `main`, then push its matching `vX.Y.Z` tag. An optional bilingual entry under `docs/releases/` appears in the release notes. Manual runs of **Desktop release** only exercise certificate-free builds and tests. Re-run failed jobs from the original tag run to resume a matching automation draft. Published files are never replaced. See the platform guides above before enabling signing. The weekly expiry job reports a failed check when a certificate needs renewal within 30 days.
