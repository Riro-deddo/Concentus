# Concentus for Windows

## 使用客户端

在 [GitHub Releases](https://github.com/Riro-deddo/Concentus/releases/latest) 选择 `Concentus-Setup-x64.exe`（当前用户安装）或 `Concentus-Windows-x64.zip`（完整解压后运行）。两种方式都适用于 Windows 10/11 x64，需要 .NET Framework 4.8 和 [WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/#download)。

- 安装目录为 `%LOCALAPPDATA%\Programs\Concentus`。可从 Windows 设置的「应用」卸载。免安装版退出后即可移除解压目录。
- 数据目录为 `%LOCALAPPDATA%\Concentus\Data`。两个桌面版本共用该目录，移除程序时保留。换电脑时，免安装版不会随文件夹带走历史。备份前先退出客户端并妥善保护备份。
- 首次打开时，点击「我的模型」检测本机已有的客户端和登录状态。从 v0.25.0 起，网页版登录与回填共用右侧浏览器的独立登录资料。网页任务仍需手动交接。
- 本地服务随窗口启动、退出，仅监听本机回环地址。首次启动时会记录一个端口，保证下次启动时能读到同一份本机记录。如提示端口占用，请先退出占用端口的应用再重试。不要随意删除 `service-port`。
- 点右上角的侧边栏图标打开或收起浏览器。支持多个标签页、前进、后退和刷新，拖动分隔线可调整宽度。点「复制任务并打开官网」会自动打开浏览器。浏览器打开时，工作台里的其他网站链接也会在其中打开，收起后仍使用默认浏览器。浏览器使用独立的登录资料。部分网站（如 Google）可能拒绝在内嵌窗口登录。
- 可在「设置」检查更新。手动升级前请等待任务结束并退出。安装版可直接运行新版安装程序，免安装版可将新包解压到新目录。
- 当前程序未做代码签名。在下载目录打开 PowerShell，运行 `Get-FileHash .\Concentus-Setup-x64.exe -Algorithm SHA256`，与该版本 GitHub 发布页的 SHA-256 比对。如果不一致，请勿运行。

## 浏览器与本机预览

可以手动输入 `localhost:5173` 或 `http://127.0.0.1:端口`，请先启动自己的开发服务器。工作台自身端口不可用于预览。离开已允许的本机来源后，如需重新访问，请在地址栏重新输入。

选中网页正文后点「引用」，检查左侧预览，加入任务或待回填的回复。请参阅[选段与追问](guide.md#继续对话与网页引用)。侧栏获得焦点时，`Ctrl+L` 定位地址栏，`Ctrl+T` 新建标签，`Ctrl+W` 关闭标签，`Ctrl+R` 刷新，`Ctrl+Tab` 切换标签。标签太多时可以用列表切换。

## 更新与回滚

v0.25.0 的更新程序可处理超过 260 个字符的下载包、解压文件和回滚备份路径。新版启动检查失败时，会尝试恢复旧文件。无需修改系统注册表。Windows 启动应用和第三方组件仍有各自的路径限制。

首次从 v0.24.0 或更早的客户端更新时，准备和安装仍由旧程序执行。如果更新准备失败，请退出客户端，从发行页手动运行新版安装程序，或将新版免安装包完整解压到一个新的短路径目录。保留原有数据目录和 `service-port`，无需清空历史记录。

## Building on Windows

Use x64 Windows, .NET Framework 4.8, PowerShell, Windows tar, Node.js 24 and npm. Run from the repository root.

```powershell
npm ci
npm test
npm run desktop:windows
```

The build script downloads the pinned Windows Node runtime, Microsoft WebView2 SDK and MSYS2 NSIS compiler into a local build cache. It validates SHA-256 before extraction, uses the .NET Framework compiler and packages the built UI, server and shared modules. License and notice files ship alongside the app and in `ThirdParty`. The toolchain cache stays under `desktop-dist/build`. Distribute only `desktop-dist/Concentus-Setup-x64.exe` and `desktop-dist/Concentus-Windows-x64.zip`. Keep these filenames stable for the browser download link. Check artifact hashes again after any code signing.

The installed app and extracted app share a per-user profile, separate from the browser. Both start a loopback service with a per-launch credential. The host attaches it to local API requests. Web model steps open the side browser. Other external HTTP(S) links use it while it is visible, otherwise in the default browser. The side browser uses a separate WebView2 profile and never receives the credential. No model credentials are included in the package.

After a release is published, the Windows installer workflow verifies GitHub's recorded SHA-256 digest and tests installation, reinstall, Start menu registration, removal and user file retention on a clean Windows runner. To repeat the check, run **Windows installer check** with the published version tag.
