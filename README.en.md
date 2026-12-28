# <img src="public/mark.svg" width="36" height="36" align="middle" alt=""> Concentus

**One local workspace for multiple AI models.** Compare independent answers, let a team discuss a proposal, or hand unfinished work to the next model.

**[Open Concentus on the web · No install](https://riro-deddo.github.io/Concentus/)**

Start in **Auto**. Sign in to OpenRouter, choose models and confirm once per task. Concentus sends prompts and collects replies automatically. Reloading the page requires fresh OpenRouter authorization.

For DeepSeek, Doubao or Kimi, open **Connect models** and use the [personal gateway](gateway/README.md#personal-gateway) guide to connect their separately billed APIs. You can also use a compatible gateway or choose the manual website option to paste replies yourself.

Developed by [Riro-deddo](https://github.com/Riro-deddo) and [RS0077](https://github.com/RS0077) · [Simplified Chinese](README.md#chinese) · [User guide](docs/guide.en.md) · [Release notes](https://github.com/Riro-deddo/Concentus/releases/latest)

**v0.33.17 · Web APIs and multi-model collaboration**

- **Have models review each other.** Choose two models in **Compare** for independent answers. Switch to **Team** for a round of peer review followed by a synthesis from the reviewer. **Auto** and **Relay** are available too.
- **Review the plan before sending.** Check recipients, attachment text, shared notes and the maximum call count. You can cap total API output. Input may also be billed. Team and Relay can share earlier replies or excerpts with later participants.
- **Choose what to keep.** On your own device you can [remember an eligible gateway for 30 days](docs/guide.en.md#pages). Reloading reconnects without sending a task. Disconnect to forget it. A separate passphrase protects saved presets and history. Use the desktop app for proxy controls, privacy checks, local clients and project workspaces.

[Release notes](docs/releases/v0.33.17.md#english) · [Previous release](docs/releases/v0.33.16.md#english) · [Evaluation](docs/quality.md)

![Concentus task editor with model selection, lead and reviewer roles, discussion options and a call budget](docs/workbench-en.png)

## Download and try it

| Platform | Download | First launch |
| --- | --- | --- |
| Windows 10 / 11 x64 | [Installer](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Setup-x64.exe) · [Portable ZIP](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Windows-x64.zip) | Launch from Start, or extract the entire ZIP and open `Concentus.exe` |
| macOS 14+ | [Universal DMG](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-macOS.dmg) | Drag the app to Applications. The same download runs on Apple silicon and Intel |
| Hosted web app | [Open now](https://riro-deddo.github.io/Concentus/) | Connect an API or use website steps manually. No Node.js installation needed. |
| Local browser app | [Versioned ZIP](https://github.com/Riro-deddo/Concentus/releases/latest) | Install Node.js 22.12+, extract the archive and run `node server/index.mjs --open` |

The sections below cover the desktop and local browser apps. For the hosted version, see the [web guide](docs/guide.en.md#pages).

Desktop apps include Node.js. Windows binaries are unsigned. The Mac app has an ad hoc signature and has not been notarized. Check the [SHA-256 file](https://github.com/Riro-deddo/Concentus/releases/latest/download/SHA256SUMS.txt) for your release. Version 0.23.0 and later support in-app updates from Settings.

Choose **My models → Offline demo → Start demo** to explore with sample data. No account or model calls are needed. For a real task, choose a connected model, write a prompt and check the participants and estimated call count before sending.

## Switching between tasks

Keep the window open while work is queued. Cancel a queued task or stop an active one individually. Reloading or quitting never resends requests automatically. Review saved checkpoints in History before resuming. Temporary tasks stay out of History. A request already sent may still incur charges.

## Five ways to run a task

Imagine building a signup page for a weekend book club.

| Mode | Try it for | How it works |
| --- | --- | --- |
| Auto | Invitations or complex signup decisions | Review the proposed participants and call cap before sending |
| Single | A short event description | One model answers the request |
| Compare | Alternative headlines | Each model answers independently. Inspect the results side by side |
| Team | A review of the copy, signup flow and accessibility | Members draft independently before discussion. The chosen reviewer checks the result |
| Relay | A long event handbook | Near the output budget, the next model receives the draft and remaining work. A finished answer ends the relay |

Auto uses task complexity to size the team. It chooses from your candidates using the task category, local check results, completed calls and response time. With little history, an explicit small parameter count is one signal. Ties retain shortlist order. Named attachment recipients keep their place. Direct tasks normally take one call, teams of two take 3–5 and teams of three take 4–7. Team mode can choose the lead from past assignment success. You can still set the lead and reviewer yourself.

Local checks cover JSON syntax, single-line output, length and simple arithmetic equalities where the requirement is clear. If a direct task has an eligible alternate, the confirmation shows its name and call limit. You can switch off review. A failed check can trigger at most one extra call with just the question and correction instructions. Attachments, prior turns, manual web tasks and explicit task limits disable the extra call.

The log preserves the candidate order used at the time and identifies required file recipients. Relay entries distinguish voluntary handoffs from output cutoffs. Local blocks add no attempts. Markdown exports include the explanations. Older entries without dispatch evidence are marked unconfirmed.

View or clear up to 256 model and category records in **Settings → Local storage → Model performance**. These local aggregates contain no questions or answers. Passing a format or arithmetic check does not establish factual accuracy.

**Team** supports delegation, rounds, live discussion and blind review. Except in delegation, new discussions wait for all initial drafts before sharing current proposals. Live checks can explore a counterexample or an unresolved minority view. Review can begin early when participants add nothing new. Relay budgets count output tokens per step and cannot measure remaining account credit.

**Review evidence** connects disputes, open questions and revisions to the transcript. Independent draft counts and matched attachment texts are separate. Identical texts count once. A quotation match cannot establish factual accuracy or independent sourcing. Use `npm run quality` to [replay offline fixtures](docs/quality.md) without accounts or model credits.

- **Follow up** below a result. Keep the same models or switch providers. Choose which comparison answers to include. Teams and relays use the final response by default. Long conversations may be shortened.
- **Resume** from the home screen or History. Check saved results, remaining models and the call limit. An interrupted response needs a new request.
- **Save a preset** to reuse the same lineup, roles and mode for another problem.

## Where answers differ

On the same inventory question, Qwen counted **81 cups** and Codex counted **87**. Their calculations show where they differed. Qwen subtracted three returned cups that could be resold. Codex added them back to stock.

![Chinese example. Qwen and Codex calculate the effect of the same return](docs/answer-compare.png)

After a Compare or Team task, choose **Show changes** and pick two answers or initial proposals. Use the up and down arrows to step through changes, or select **Numbers only** to filter passages. **Full text** restores the surrounding context and **Originals** preserves Markdown and whitespace. Comparison runs locally without model calls.

## Keep a website beside your work

Open the browser at the top right of the desktop app or click **+** in the tab strip. Enter a URL or the address of a running development server such as `localhost:5173`. Drag the divider to resize the panel. Hiding it keeps your tabs open.

![Chinese interface. The new tab with search, Side chat, Workspace and Open file](docs/browser-home.png)

- **Side chat** returns to your task or follow-up draft. Choose **… → Search tasks** to find a past conversation.
- **Workspace** opens your project. Search by file name or relative path in a new tab. Choosing a result focuses its preview button without selecting the file or sending it to a model. Turn on **Project only** to exclude web results. Search shows match counts and index coverage. Open the full list in Workspace when more matches are available.
- **Open file** previews UTF-8 text or a PNG, JPEG or WebP image locally. Press `Esc` to return. [New tab guide](docs/guide.en.md#new-browser-tab)

![Windows example in Chinese. Selected text from a book club website appears in the quotation editor beside the page](docs/browser-preview.png)

1. Select text on the right and choose **Quote selection**. Review the text and any source shown. Add a comment such as “Rewrite this invitation for first-time visitors.”
2. Choose **Add to draft** to append it to a task, follow-up or workspace prompt. Edit it before sending.
3. In **Workspace**, open a project and choose which files to share. Review the proposed changes before applying them. Project notes stay separate by folder. Select **Share project memory for this task** to include them in a single run.

With focus in the browser, use `Ctrl` on Windows or `⌘` on Mac with `L`, `T`, `W` and `R` to focus search or the address bar, open a tab, close a tab and reload a page. See the [Windows](docs/windows.md) and [Mac](docs/macos.md) guides for details.

## Connect your accounts

| Connection | What to use |
| --- | --- |
| [Local clients](docs/guide.en.md#local-clients) | Concentus detects Codex, Antigravity, Claude Code, Gemini CLI, Qwen Code and Ollama. Choose **Use** for a connected client |
| Web apps | Use DeepSeek, Doubao or Kimi alone, or pick two or three for a comparison or ordered relay. Sign in and send prompts manually on each site. Select the matching step to paste and review the reply before submitting |
| API | A provider or OpenRouter API key for automatic calls. Chat subscriptions and API usage may be billed separately |
| Accounts | A local Open WebUI account or Huawei Cloud Pangu IAM. Enter other website passwords only on the provider’s site |

**Switching tasks in the browser**　With the sidebar hidden, select the task count at the top to see **Needs input** first. Returning to a conversation restores your reading position. After a brief interruption, Concentus retries reading missing output up to four times without resubmitting the task. Choose **Reconnect** to refresh the status once the local service is back. Reloading or closing the page still interrupts tasks.

**Per-API proxies**　Open **My models → API → Advanced settings** for the service handling the request. For example, if you use Claude through OpenRouter, configure OpenRouter. A saved proxy handles model calls and account model lists. If the proxy fails, Concentus stops the request without trying a direct connection. Providers usually see the proxy’s exit IP and can still identify your account. [Scope, credentials and limits](docs/guide.en.md#per-api-proxies)

On Windows x64 and Mac, you can install missing command-line tools directly. Concentus downloads and verifies a pinned official package and installs it under `~/.concentus/clients` for your user account only. Ollama needs no sign-in. The Windows download is about 1.81 GB and starts a local service after installation. Download models separately.

The desktop browser has its own sign-in profile. Connections and task handoffs use the same profile. Web replies receive only the selected text to preserve formats such as JSON. The app warns when you paste the task itself or repeat a published contribution in a budgeted live discussion.

The model library refreshes daily by default. When scores are available, the leaderboard shows the top 30 by Artificial Analysis Intelligence Index. Access depends on your connection. See [Connect models](docs/guide.en.md#connect-models).

## Where data goes

**Review before sending**　Open **Recipients** and **Send preview** to check models, API session labels, routes, materials and prior context. A connection change requires fresh approval. Detected credentials pause delivery. Website handoffs include a check of the text to be copied. A redacted follow-up starts from the current question and materials. You decide whether to edit warnings such as paths, time zones and proxy identifiers.

**Who receives a follow-up**　In Compare, each model starts with its own answer. **Quote only this answer** changes the source and keeps the recipients. **Ask only this model** selects the original model alone. Both wait for confirmation. Check each recipient’s history and assigned materials before choosing **Share selected answers**.

**Cleanup and sync**　Check record numbers, timestamps and linked items before removal, then review the result. Privacy center separates permission from eligible account counts and shows what triggered the last activity. Refreshing a client card targets that client alone. A failed scan leaves the previous results marked as stale.

**Updates and exports**　Updates wait for confirmation when work is still open. You can remove the download separately. Choose **Answers only** or **Full record with history**. An answer can itself quote earlier text.

**Privacy center**　**Network activity** groups session counts by service, purpose and route. Pause optional background sync even during a task. In-flight operations can finish. Manual requests, separate apps and updates can still connect. All 20 model APIs support manual proxy checks. GeoJS sees the lookup’s exit IP. Split or rotating routes can use a different exit for model calls.

**Local storage**　Turn on **Temporary task** before typing to skip local drafts, history and checkpoints for the chat and its follow-ups. Undo restores temporary mode. In **Settings → Local storage → Local privacy review**, select records to check and preview deletion. Selected export files are read-only. History expiry is off by default with options for 7, 30, 90 or 365 days. Checks can miss secrets or flag examples. Providers and separate clients may retain data.

Workspace snapshots contain only the affected files. Snapshots and the key are in local app data, accessible to the same OS account. Each project retains up to 20 batches for 30 days. You can delete them manually. Keep a separate full project backup.

- History, presets and project notes are stored locally in plain text. History holds up to 20 recent entries plus 20 open checkpoints, subject to available storage. A follow-up contains a copy of previous turns. Delete related entries separately if you want to remove those copies.
- **Settings → Save drafts on this device** is off by default. If enabled, task, follow-up and workspace text stays on this device in plain text for up to seven days, including anything inserted into the prompt. Separate attachment and web excerpt cards, their recipients and project file selections must be added again. A saved prompt can keep a reminder that cards were present. Saving a pending desktop review requires separate consent. Applying it still requires confirmation.
- The local service keeps configured API keys and proxy credentials in memory only. Saved proxy addresses, ports and limits stay on this device. Your browser manages website sessions.
- Attachment labels keep just the file name. Web quotes omit the address bar path, query, IP addresses and common intranet names from the source label. Check the file name and selected text for personal details.
- Cloud models receive the task and relevant context. Teams, relays and follow-ups may share one model’s output with another. Review the files, excerpts and recipients before sending.

## Build from source

Use Node.js 22.12 or later.

```sh
git clone https://github.com/Riro-deddo/Concentus.git
cd Concentus
npm ci
npm run build
npm test
npm start
```

`npm start` opens the browser edition. For the native side browser, run `npm run desktop:windows` on Windows or `npm run desktop:macos` on a Mac. Check the [Windows build requirements](docs/windows.md#building-on-windows) and [macOS build requirements](docs/macos.md#building-on-macos).

[Design and references](docs/design.md) · [Catalog maintenance](docs/maintenance.md) · [Releases](docs/releases.md) · [Report an issue](https://github.com/Riro-deddo/Concentus/issues)

## Credits and license

- [Riro-deddo](https://github.com/Riro-deddo) built multi-model collaboration, project memory and in-app updates.
- [RS0077](https://github.com/RS0077) improved [web reply handling](https://github.com/Riro-deddo/Concentus/pull/1) and added [follow-up conversations](https://github.com/Riro-deddo/Concentus/pull/2) and the [desktop side browser](https://github.com/Riro-deddo/Concentus/pull/3).

Copyright © 2026 [Riro-deddo](https://github.com/Riro-deddo)

Source is available under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE), which restricts use by certain parties. See the [license terms](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
