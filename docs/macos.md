# Concentus for macOS

[下载 Mac 通用版](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-macOS.dmg) · [版本与校验值](https://github.com/Riro-deddo/Concentus/releases/latest)

## 安装和使用

1. 在苹果菜单中打开「关于本机」，确认系统是 macOS 14 或更新版本。Apple 芯片和 Intel Mac 共用一份安装包。
2. 打开 `Concentus-macOS.dmg`，把 Concentus 拖到「应用程序」，推出磁盘映像，从「应用程序」打开和声。
3. 点击「我的模型」查看本机已有的客户端和账号，或者先使用「离线演练」。选择任务模式和模型，确认发送范围后再运行真实任务。

**首次打开**　本版仅带有本地临时签名，尚未使用 Apple Developer ID 签名，也没有经过 Apple 公证。macOS 可能阻止打开。请查看 [Apple 的安全说明](https://support.apple.com/zh-cn/102445)。可以在下载目录运行 `shasum -a 256 Concentus-macOS.dmg`，与同一发布页的 `SHA256SUMS.txt` 比对。如果不一致，请勿运行。受管理的设备请遵守组织的软件安装要求。

**连接模型**　应用自带 Node.js。打开工作台不需要终端。个别客户端需要交互登录，点「登录」后由系统终端运行对应工具的官方登录流程。点「复制任务并打开官网」会在右侧浏览器中打开网页版模型，按界面提示交接。点右上角的侧边栏图标可打开或收起浏览器，支持多个标签页、前进、后退和刷新，拖动分隔线调整宽度。浏览器打开时，其他网站链接也会在其中打开。它使用独立的登录资料，部分网站（如 Google）可能拒绝在内嵌窗口登录。各模型的网络、账号、权限及费用要求保持不变。

**浏览器与本机预览**　侧栏功能适用于 v0.24.0 之后的主分支构建。可以在地址栏手动输入已启动的开发服务器地址，例如 `localhost:5173` 或 `http://127.0.0.1:端口`。请使用工作台之外的端口。离开该本机来源后，如需重新访问，请在地址栏重新输入。选中网页正文后，点引用图标，检查左侧预览再加入草稿。详见[选段与追问](guide.md#继续对话与网页引用)。

侧栏获得焦点时，⌘L 定位地址栏，⌘T 新建标签，⌘W 关闭标签，⌘R 刷新。收起面板会保留当前标签页。标签太多时可通过列表切换。

**保存和更新**　关闭窗口或按 ⌘Q 会退出程序并停止本地服务，有任务运行时会询问。可以在「设置」检查更新。手动升级前请先完成任务并退出，再把新版本拖入「应用程序」替换旧版本。

- 本地服务端口和模型目录缓存保存在 `~/Library/Application Support/Concentus/Data`。端口被占用时，请先退出可能正在运行的另一个实例。请保留 `service-port` 文件，确保本机工作台地址稳定。
- 历史、常用组合及偏好保存在应用专用的 WebKit 数据中。它们不会从 Safari、其他浏览器或 Windows 自动迁移。请在清理应用数据前导出需要保留的结果。
- 移除应用时，先退出再将「应用程序」中的 Concentus 移至废纸篓。应用本体与用户数据分别保存。

## Building on macOS

On a Mac with Xcode, Node.js 24 and npm, run these commands from the repository root.

```sh
npm ci
npm test
npm run desktop:macos
```

The output is `desktop-dist/Concentus-macOS.dmg`. Keep its filename stable for the browser download link. Both the native AppKit host and bundled Node runtime contain arm64 and x86_64 slices. The build verifies the SHA-256 of each pinned Node archive, bundles the required notices, signs nested code before the app with local ad hoc signatures, and checks both the bundle and disk image. These signatures do not establish a verified Apple developer identity. See [Apple's guidance on downloaded apps](https://support.apple.com/en-us/102445).

The host opens only its loopback workspace in WKWebView. A private pipe carries a per-launch credential for the first navigation. The local service exchanges it for an HttpOnly session cookie restricted to the API path. The web app uses the same request and streaming interfaces as the browser edition. Web model steps open the side browser. Other user-activated external links use it while it is visible, otherwise in the default browser. The side browser has a separate website data store and never receives the credential.

Run **macOS universal client** in GitHub Actions to build and test an artifact. After packaging, the Intel and Apple silicon jobs each mount the same image, copy the app, eject the image and run two offline launch checks with a disposable profile. The checks exercise the real WebKit view, local API, mode switch, storage and shutdown. No Apple credentials or model account tokens are needed for this workflow.
