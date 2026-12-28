# Concentus user guide

[Project home](../README.en.md) · [简体中文](guide.md)

This guide covers the main branch. Check the [release notes](https://github.com/Riro-deddo/Concentus/releases/latest) to see what ships in your download.

<a id="pages"></a>

## Hosted web app (v0.33.17)

[Open the web app](https://riro-deddo.github.io/Concentus/) in its default **Auto** mode. Sign in to OpenRouter or connect a gateway, choose models and confirm once per task. Concentus sends prompts and collects replies automatically. Choose **Compare** for independent answers or **Team** for peer review and a final synthesis.

### Connect a service

- **OpenRouter**. Allow the popup, check the spending limit on OpenRouter and approve access. Keep the original tab open. You can also enter a dedicated spending-limited key. Reloading the page requires fresh authorization or key entry.
- **DeepSeek, Doubao and Kimi**. Open **Connect models** and follow the provider guide to set up separately billed API access. Configure provider keys and model IDs on your [personal gateway](../gateway/README.md#personal-gateway). One gateway can serve all three. Enter only its URL and a separate gateway token in the app.
- **Compatible gateway**. Use a trusted HTTPS gateway that permits cross-origin requests from the app. Include the version path, such as `/v1`. Leave model IDs blank for automatic discovery or enter comma-separated IDs. Neither method verifies access.
- **Manual website steps**. If you only have a chat account, start a new chat on each provider’s site, send the prompt and paste the reply back. When mixing sites and API models, only website steps require pasting. Enter passwords only on the provider’s own site.

**Remember this gateway for 30 days**　Opt in on your own device only. Use HTTPS, automatic model discovery and a separate gateway token of 32 to 256 characters (A–Z, a–z, digits, `_` and `-`). The browser stores the connection locally in encrypted form and tries to reconnect on reload. It restores the selection, mode and budget only when all selected models come from remembered gateways and match exactly. Tasks still require confirmation. Disconnect to forget the gateway.

### Choose models and follow up

- Filter by provider or connection, or search with several keywords separated by spaces. Open **Selected** to change the relay order. Reordering keeps explicitly assigned leads and reviewers.
- New tasks in this tab reuse the last mode, models and budget. They start without the previous question or notes. **Reset setup** returns to defaults while keeping your draft text.
- Switch between side-by-side and stacked comparisons on a computer, or tap a model name on a phone to jump to its answer. Choose **Follow up**, edit the quote and enter a new question. Only the author of that answer is selected by default. Check the recipients if you change models. Return to your original draft when done.
- Search **This session** by task title or model name, or filter for running tasks and tasks that need input.

### Run and save a task

1. Pick a mode. **Auto** chooses a single answer or a team from your selection based on task complexity. **Relay** can pass unfinished work along at the output limit or on a handoff marker. It cannot read remaining website quotas.
2. Set call and total output limits in **Budget & notes**. All participants see the shared note. Text attachments go into the prompt. Select **Review input**, check recipients and endpoints, then **Confirm and run**. Team and Relay can share previous replies or excerpts with later participants. Input may also be billed. Website budgets are advisory.
3. Switch or stop tasks under **This session**. Stopping cannot recall sent content or reverse charges. By default tasks last for this page session. Before reloading, export plain-text Markdown or open **Presets & history** to create an encrypted local library with a separate passphrase of at least 12 characters. Auto-save only lasts until the library locks. Lost passphrases cannot be recovered.

**Privacy boundaries.** GitHub Pages hosts the app. The OpenRouter callback includes a one-time code that the page clears from the address bar. Connections stay in page memory by default. Other people using the same browser profile may be able to use a remembered gateway. Services contacted directly can see your IP and the page origin. Keep secrets out of tasks and attachments. Use the desktop app for proxy controls, privacy checks, local clients and project workspaces. The following sections cover the desktop and local browser apps.

## Running multiple tasks (v0.33.16)

### Switch between conversations

1. Submit a task, then choose **New task** in the sidebar to start another. For example, ask one model to summarize meeting notes while a team compares two proposals. Choose the mode, models and budget for each task separately.
2. In **Task desk**, select a title to check progress. Other tasks keep running. When a task shows **Needs input**, open it, check the step and submit the web reply. A task waiting solely for your reply frees a slot for other work.
3. Use the square on a row to **Stop task** or **Cancel queued task**. Other tasks continue. A queued task may have completed earlier steps, and providers may still charge for requests already sent. If you submitted a request on a provider’s website, return to that site to stop it.

The desk lists active tasks in this window and up to four recently finished regular tasks. **Hide finished tasks** clears those shortcuts and keeps your history. Find temporary answers in **Pending work** before closing the window. They disappear when the window closes.

With the sidebar hidden, select the task count at the top to see **Needs input** first. Returning to a conversation restores your reading position. After a brief interruption, Concentus retries reading missing output up to four times without resubmitting the task. Choose **Reconnect** to refresh the status once the local service is back. Reloading or closing the page still interrupts tasks.

### Set concurrency and recover progress

Open **Task desk → Concurrency settings**. **Automatic** allows 1–4 tasks based on available processors and free memory. You can choose 1–8 manually. Set the limit to 1 to let tasks take turns using models. Multiple models within one task can still work in parallel.

All windows and workspaces connected to the same local service share the limit. Check **Capacity** for the current ceiling. Resource constraints or provider rate limits can leave some calls queued even with a free slot. Lowering the limit delays subsequent work and lets active calls finish. Each task has its own budget and usage totals.

Keep the window open while tasks run or wait. Refreshing or closing it interrupts its tasks and loses queue positions and unsubmitted web replies. After reopening, find an unfinished regular task in **History**, choose **Resume task**, check the saved steps and new budget, then choose **Confirm and resume**. Incomplete steps may require new calls. If you see **Latest result not saved**, try **Retry save** first. This retries only the local write.

### Work on projects in parallel

At the top of **Workspace**, choose **+ New task**. Switch between up to eight numbered tabs. Each new tab tries to open the current project. Use **Switch folder** to work elsewhere. Select files, choose models and review changes separately in each tab. Tabs for the same folder share files on disk. If two proposals edit the same file, check the second against the latest version after applying the first. If changes conflict, refresh the files and generate a new proposal.

To stop a project task, return to its tab and choose **Stop**. Resolve pending edits before closing the tab. On desktop, enable local drafts and choose **Save review locally** when available. Reopen the same folder in the matching numbered tab to resume review. Closing a tab clears its input, file selection, unsaved notes and undo history. Files already written stay on disk.

## Drafts, sharing and review

Compare conflicting saved drafts in **Pending work**. Text inserted into the prompt stays with the draft. Add separate cards and choose recipients again after reopening.

Use **Only this author across turns** on comparison follow-ups, then choose earlier turns. Filtering only the latest turn retains earlier combined replies. Review additions per recipient. Older merged replies with unclear authorship are excluded by default.

Retry the original relay step to opt in to its directed material. Reassigning a step clears that selection. Confirm updated prices and limits. When checks remain unresolved, inspect the text before using the one manual retry or explicitly accepting the answer.

After starting a new task, restore the draft in **Pending work** even after Undo disappears. Compare a board message with draft project notes before appending it. Reopening the current folder refreshes its files. Verify each download before restarting.

If a relay cannot finish, check which step runs out of shared allowance. Adjust the limit or confirm a shorter plan. When automatic review still fails, edit the task, retry only the review or choose **Accept review anyway**. Acceptance leaves the check result unchanged.

1. Check required calls and the final review allowance before optional discussion. After trimming a plan, review recipients, calls and costs again. A reserve applies to this plan and cannot lock funds at the provider.
2. Open **Pending work** in the sidebar or update panel. The list shows only types and numbers by default. Resume an item or export draft text. Project notes can wait until later. Temporary answers and unsent board messages disappear when the window closes.
3. Expand **Recipients** to check turns, excerpts and attachments per model. Match step numbers in **Send receipt** to the execution log. Select and confirm sharing again when you restore a comparison draft. Receipts do not create another copy of a conversation.
4. Under **Settings → Local storage**, check each linked draft against its source history number. Expand **Cleanup receipt** after confirming and match the numbers with the preview. Numbers belong to this operation only.
5. Check scan progress, partial results and sync counts in the privacy center. Cancelling a queued request before it starts leaves the last actual initiator unchanged.

## macOS desktop app

**[Download the universal Mac app (DMG)](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-macOS.dmg)** for Apple silicon and Intel Macs running macOS 14 or later. Node.js is included. You can launch the app without a terminal.

Open `Concentus-macOS.dmg`, drag `Concentus.app` into **Applications**, then open it from there. Select **My models** to check available connections or **Offline demo** to explore the app.

This build has a local ad hoc signature only. It lacks Apple Developer ID signing and notarization, so Gatekeeper may block the first launch. Check the SHA-256 digest in [Releases](https://github.com/Riro-deddo/Concentus/releases/latest) and review [Apple’s safety guidance](https://support.apple.com/en-us/102445). [Mac details and build instructions](macos.md)

## Windows desktop app

Runs in its own window on Windows 10 or 11 x64. Node.js is included. You can launch the app without a terminal.

- **[Download the installer](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Setup-x64.exe)** and open Concentus from Start or the optional desktop shortcut.
- **[Download the portable ZIP](https://github.com/Riro-deddo/Concentus/releases/latest/download/Concentus-Windows-x64.zip)**, extract the whole folder and open `Concentus.exe`. Keep the files together.

Open **My models** to connect a model or choose **Offline demo** to try the app. The desktop app requires .NET Framework 4.8 and [Microsoft WebView2](https://developer.microsoft.com/microsoft-edge/webview2/#download). If WebView2 is missing, Concentus offers to open Microsoft's download page. The app and installer are unsigned. Windows may display a publisher warning. SHA-256 checksums are available in [Releases](https://github.com/Riro-deddo/Concentus/releases/latest).

Both desktop editions share `%LOCALAPPDATA%\Concentus\Data`. Uninstalling preserves this folder. Browser history, presets and preferences stay in the browser profile. To update, finish running tasks, quit the app and run the new installer. [Desktop details and build instructions](windows.md#building-on-windows)

## In-app updates

If a check fails, the app keeps the last known download progress. You can discard the local copy while offline. Reconnect and verify the update before installing. If another process is holding a file, retry cleanup once it is free. Progress clears after cleanup succeeds.

From v0.30.3, an open browser pane pauses automatic restarts. Save any web form edits before installing. A download making progress can continue. A 30-second stall triggers a retry. After restart, the local service and main UI are checked independently of third-party client scans.

From v0.30.2, browser sign-in and unsaved answers pause restart. Finish or cancel sign-in, handle the unsaved answer and approve installation again. From v0.30.5, third-party components retry up to four times on transient errors or 30 seconds without progress. When the server asks for more than a minute, wait before retrying manually. Resumption requires the same platform, version and digest. Concentus updates follow the separate policy below.

Coming from v0.22.0 or earlier? Install v0.23.0 or later manually once. The Windows installer, portable app and Mac app then check for stable releases at startup and every six hours. Check manually in **Settings → Check for updates**. Offline mode disables network checks.

Confirm to download the matching package in the background. The client verifies the signed release metadata, version, file size and SHA-256. It waits for tasks and outstanding edit approvals before restarting. Save any unsubmitted work first. You can cancel, snooze or skip a version. If the new app fails to start, the updater attempts to restore the previous version. Keep your profile directory to retain local history and presets.

While drafts, follow-ups, workspace inputs or temporary work remain open, the updater waits for restart confirmation even with draft saving off. Wait or remove the download separately. Checking for updates or starting a download clears expired update files. Choose **Answers only** or **Full record with history** when exporting. Answers can contain quotations. Save unsent text and attachments separately before restarting.

Starting with v0.26.0, interrupted or stalled downloads and temporary server errors trigger up to three automatic retries. The update panel shows progress and a countdown. If the server ignores range requests, the app downloads a fresh copy. Verification failures stop the update and clear the damaged file.

- **After reopening**, check for updates and choose **Resume update**. The app recognizes partial downloads from the last seven days for the same version, platform and checksum. **Remind me later** keeps progress. **Cancel update** and **Skip version** clear it.
- **After the last retry**, choose **Retry download**, then **Install and restart** when ready. Upgrading from v0.25.0 or earlier still uses the previous downloader. Use the downloads above if it has trouble.

Failed update checks retry when connectivity returns or after five minutes. Typing, adding a quote, inserting file text, switching presets or receiving a pending review can pause automatic restart. Save your work and resolve pending changes before choosing **Install and restart**. Reconnect session-only providers after relaunch.

Starting with v0.27.0, completed downloads can also be reused for seven days. After relaunch, the app checks the signed manifest again and verifies the file. You must approve installation again. Your previous downloader handles the initial upgrade to v0.27.0.

On Mac, move the app from the disk image to a writable Applications folder. The update signature is independent of OS code signing and notarization. System security prompts may still appear. Use the official release links above for manual recovery.

## Run in a browser

1. Install [Node.js](https://nodejs.org/) 22.12 or later. Download and extract the versioned browser ZIP from [Releases](https://github.com/Riro-deddo/Concentus/releases/latest). The automatically generated source archives require a build.
2. On Windows, double-click `start.cmd`. On macOS or Linux, run `node server/index.mjs --open` in the extracted folder. Keep the terminal open. Press Ctrl+C to stop the service.
3. Open [the workspace](http://127.0.0.1:43121/) and select **My models**. Choose a connected model or add a connection. To explore without using account credits, choose **Offline demo** and then **Start demo**.
4. Select a mode above the prompt in **New task**. Type your request or use + for attachments, project folders or references. Select models in the lower left of the composer, then use the blue arrow to review providers and call counts before confirming.

**Auto** ranks selected candidates locally and previews the participant count and call range below the prompt. **Team** shows lead, reviewer and discussion settings. **Relay** shows the model order and token limit per step. On small screens, use the top left button to open the sidebar and the bookmark icon to save a preset.

When upgrading, stop the old service before launching the new one. Keep the same browser profile and port to retain history, presets and language preferences. Set the `PORT` environment variable before launch if you need a different port.

## Follow-ups and browser excerpts

After you confirm a request, the composer stays at the bottom. You can start drafting while the model replies. Pressing Enter during a run does not queue a request. Once the task ends, review the context and confirm before sending. If you stop without a complete answer to include, the composer tells you the next message will start separately.

Single and Compare show partial replies from providers that support streaming. Scroll up to pause automatic scrolling and select the down arrow to return to the latest message. Usage, the execution log and export controls sit below the replies. In the sidebar, select the turn count to expand a thread of completed follow-ups and open or delete individual turns.

Ask another question below a result. Team and Relay use the final answer. Compare defaults to **Each model uses its own answers**. Open **Include answers** to select replies. Check the slot, provider, model and excerpts before sending. Unmatched participants receive only the current question and assigned materials. Ambiguous matches require a new selection. Older turns without clear authorship are omitted. Separate history and new material share a 12,000-character allowance.

**Quote only this answer** changes the source and keeps all recipients. **Ask only this model** switches to the original model alone and waits for confirmation. Sharing selected answers or switching to collaboration can send selected answers and quotations to all recipients. Check each recipient’s context and materials. Start a new task to exclude earlier content.

A follow-up accepts 8,000 characters. The combined request fits within 12,000 characters, so older turns may be shortened or omitted. Each follow-up stores its own copy of earlier exchanges. Search matches the current question and results. Exports include context. Deleting the original entry leaves copies in later records.

In the same window, each task keeps its own follow-up draft, models and answer selection. Return to the original task after a failed send. A successful send or deletion of the original history entry removes its draft. Deleting a continuation can restore the earlier checkpoint. A new call still requires confirmation.

**Settings → Save drafts on this device** is off by default. Enable it to keep task, follow-up and workspace text in plain text for up to seven days, including text inserted into a prompt. Add separate cards and select recipients again after reopening. Avoid secrets. Turning it off clears saved drafts and the keys to saved reviews. Open drafts and history remain. Unsubmitted web replies stay in the current window only.

### New browser tab

Open the browser at the top right of the desktop app or click **+** in the tab strip. Enter a URL or `localhost:5173` to preview a site alongside your task. Use Ctrl+L (⌘L on Mac) to focus search, ↑ and ↓ to select a result and Enter to open it. The new tab matches file names locally. Choose **Search Google** to send a query to the search engine.

- **Side chat** returns to your task or follow-up draft. Use **…** to search task history.
- **Workspace** opens your project. Once you have chosen a folder, search its file names or relative paths in a new tab. Choosing a match focuses its preview button without selecting or sending the file.
- **Open file** previews a local UTF-8 text file up to 2 MB or a PNG, JPEG or WebP image up to 10 MB. Press Esc to return. HTML and source files appear as plain text.

On Windows and macOS, a narrow side panel moves Back and Forward into **Tabs and navigation** in the tab strip, even with a single tab. Widen the panel to bring the buttons back. Browser controls, tooltips and accessibility labels follow the app language. On Mac, you can select the search tab again or return from a website and still click an existing result to locate a file in the current project.

On a website, select up to 4,000 characters of page text and choose **Quote selection**. Check the excerpt, add a comment and choose **Add to draft** for a new task, follow-up or workspace task. The source label usually includes the domain. It omits the address bar path, query, IP addresses, single-label hosts and common intranet names. Concentus checks the name locally without a DNS lookup. Check the selected text for addresses, personal details and secrets.

For manual web steps, choose the destination if multiple replies are waiting. Only the selected text goes into a reply. Check the full response, especially JSON, before submitting it. Independent first drafts may match. Pasting the task itself or repeating a published message in a later live reply triggers a warning. Use copy and paste for longer answers or exact formatting.

A draft started as a separate question stays detached after reopening. Ambiguous legacy drafts do not attach previous answers automatically.

## Health & diagnostics

After an update, check the version and last installer result. The local receipt lasts up to 14 days and contains only timing, versions, platform, a random attempt ID, stage and outcome. If progress stalls, refresh status. Wait for the installer to exit before reopening the app to check its version.

Open **Settings → Health & diagnostics** for local service, six client checks, history storage and update status. A recheck may contact configured account services. Login results can appear before the model list finishes. Manual refresh retries an inconclusive sign-in check once. A confirmed sign-out requires signing in again.

During CLI installation, **My models → Clients** shows speed and estimated time left. After restarting, resume or discard a matching partial download less than seven days old. If the file is in use, close the other app and retry cleanup. Health checks list current availability separately from the latest setup attempt in this session.

**Export report** includes the CLI version, local operation ID, phase, attempt timing, bytes, status codes and error categories. It saves a local JSON file with platform, version, states, counts and timing and retry information for up to 20 recent scans in this page session. It omits account names, keys, model names, command output, project paths and conversation text. Nothing is uploaded automatically. Inspect the file before sharing.

## Local storage and recovery

Long tasks reuse unchanged step content. Broken continuation links are flagged separately so readable records remain exportable. If migration fails, export readable records before freeing space. Keep the original app data until you have a backup.

The first upgrade migrates the index and per-task content in a single transaction. Large histories load summaries first and fetch bodies for details, full-text searches or exports. A failed migration keeps the old records. If space runs out, export readable history, free space and reload. Close older windows before upgrading to avoid simultaneous writes across versions.

Open **Settings → Local storage** for task, checkpoint and draft counts and the UTF-8 size of the history JSON. Actual disk use can also include indexes and compatibility copies. Near the checkpoint limit, back up before removing records in **Search tasks → Unfinished only**.

- **Export history** saves plain JSON containing prompts, replies, models and usage. Prompts may include pasted file text and quotes. Account settings, separate drafts and saved workspace reviews are excluded. Keep the file private.
- **Import history** accepts the new format and legacy backups up to 256 MiB. New backups combine all checked parts in one JSON file. The app tests the restore reader before download. Keep the original file intact and import it in v0.30.3 or later. Check the count before merging. Identical entries are skipped. Conflicting IDs, insufficient capacity or failed checks cancel the entire import. Importing never starts a task or restores project snapshots.
- **Remove completed tasks** includes resolved continuations. Open checkpoints and separate new task drafts remain. Follow-up drafts belonging to deleted records are removed. Unreadable records can be exported separately. Clearing all history also removes isolated records.
- If a save fails, choose **Retry save** without another model request. Export the answer or remove completed tasks to free space. A forced quit can lose results still in memory.

## Task checkpoints and project memory

Starting with v0.24.0, **New task** saves a local checkpoint at launch and after each completed step. After a stop or unexpected exit, choose **Review progress** on the home screen or open the unfinished task in **History**. Select **Resume task**, review the saved answers, remaining models and call limit, then choose **Confirm and resume**. Long-form tasks with a handoff use the relay continuation controls.

- Independent comparisons retry only missing answers. Team runs can reuse completed assignments, contributions and reviews. Rounds that depend on missing answers run again. Live discussions account for saved contributions and recorded silent turns against the budget.
- Restarting the app sends no new task requests. Partial streams must be retried and previous calls may already have been billed. Reconnect expired sessions first. A continuation creates a new entry, with earlier entries subject to history limits.
- Starting with v0.30.1, the first write imports existing history from the same profile and address into local IndexedDB. Restarting reads the committed records first. A local copy in the old format supports compatibility. Clearing site data removes both copies. Avoid alternating between old and new versions in the same profile.
- If the first checkpoint cannot be saved, the task stays unsent. Check free space, site storage permissions and the number of unfinished tasks. After you confirm quitting a running task, the desktop app waits for the save. If warned, keep the window open to export results.
- A resumed task uses a fresh budget. The check covers models that can still contribute or review. Contributors with no remaining work no longer block a new limit.
- History stores prompts and replies as plain text in this profile. Keep up to 20 recent entries and 20 open checkpoints, subject to available storage. Team and relay checkpoints each have a 2 MiB JSON limit.
- Loading a preset with no prompt keeps the current draft and conversation. If both contain text, choose which to keep.

Use **Workspace → Project memory** to save conventions and next steps. **Extract from result** creates a local draft to review before saving. Notes are limited to 4,000 characters and isolated by folder. Moving or recreating a folder may start a new memory. Edit or clear notes at any time. Only **Share project memory for this task** sends the notes to the selected models for that run. Changing models or editing notes clears consent. Keep credentials out of notes.

Workspace records the last task’s time, status, file and model counts, and execution settings locally. You can reuse settings manually. Automatic write permission never carries over. Project memory does not automatically save files, replies or pending changes.

Reload the same window to return to a pending review while the session is valid. The update panel also links back to the workspace. On desktop, enable local drafts and separately confirm **Save review locally** to encrypt the proposal, original files and selected dependencies for up to seven days. The local profile holds the recovery key. Reopen the same folder to review or delete it. Applying changes requires a file check and your confirmation. Disabling local drafts removes the key. The service cleans up expired files.

## Task entry and attachments

Use **+** in New task or a follow-up to add files, paste screenshots, drop files, quote web text or select a past answer. Opening a folder carries the task description into Workspace. The original draft stays available. File attachments and chat history do not transfer automatically. In Workspace, **Add material** inserts reviewed text into the project prompt for all project participants.

- Local extraction supports UTF-8 text, code and CSV up to 1 MiB each. Text PDFs (up to 150 pages), DOCX body text, visible XLSX sheets and static PNG, JPEG or WebP files can be up to 12 MiB each. Images are limited to 12 megapixels and 8192 pixels per side. Only recognized Chinese and English text is used. Check OCR output and convert scanned pages to images first. Encrypted files and macros are unsupported. Formulas do not run. Extraction stops at 200,000 characters per item.
- Attach up to 12 items. Click a name to edit excerpts. Share up to 12,000 characters total, including file names and separators. Attachment labels omit folders and drive letters. Check file names and excerpts for personal details. Choose recipients explicitly and recheck them after changing modes or participants. Unsubmitted attachments stay in the tab and are lost on reload. Shared text can appear in local history, checkpoints and history exports.
- Expand the confirmation to inspect direct inputs. A model can quote its material in a team response or a handoff. Directed assignments in these modes require approval for group circulation. Use independent comparison or a single model for confidential data. Follow-ups do not automatically reattach source text but may include answers that quote it.
Auto uses task complexity to size the team. It chooses from your candidates using the task category, local check results, completed calls and response time. With little history, an explicit small parameter count is one signal. Ties retain shortlist order. Named attachment recipients keep their place. Direct tasks normally take one call, teams of two take 3–5 and teams of three take 4–7. Team mode can choose the lead from past assignment success. You can still set the lead and reviewer yourself.

Local checks cover JSON syntax, single-line output, length and simple arithmetic equalities where the requirement is clear. If a direct task has an eligible alternate, the confirmation shows its name and call limit. You can switch off review. A failed check can trigger at most one extra call with just the question and correction instructions. Attachments, prior turns, manual web tasks and explicit task limits disable the extra call.

View or clear up to 256 model and category records in **Settings → Local storage → Model performance**. These local aggregates contain no questions or answers. Passing a format or arithmetic check does not establish factual accuracy.

- In **Auto**, editing your request can change who participates. Named attachment recipients keep their place. **All participants** sends the material to the confirmed lineup for this task. Confirm attachment sharing separately before sending. Reassign the material if you removed its recipient.

## Task boards

Open the message icon on a task or result, or choose it under **+**. Notes are private by default. Select text to quote it in the draft. Files and model outputs do not enter discussions automatically. Add members and authorize a separate budget for model replies. You can take notes during an active task. Already dispatched requests do not change.

Use the board for single-model notes, team contributions or relay handoffs. Review suggested decisions and disagreements against the original messages. In comparison mode choose which answers to post after independent runs finish. The local service holds up to 24 temporary boards in memory. Restart clears them and reloading the tab can lose the link. Review and save important decisions as project memory. Project boards persist separately.

In Workspace, request local file suggestions based on paths, text excerpts, direct references and matching tests. Review up to ten suggestions and their reasons. Select files explicitly. Where applicable, review the recommended JavaScript test and dependencies and confirm verification in separate copies before applying edits.

## Collaboration board

Stop before switching accounts. Changing a connection inside Concentus invalidates affected approvals and previews. External CLI account changes may be invisible to the app. Review earlier history before reauthorizing. Cancelled requests may still be billed. Retry an unacknowledged post without changing it to reuse its original delivery ID.

1. Open a project folder in **Workspace** and select **Collaboration board**. Manage members independently of your project task. Use verified models with automatic connections. Website accounts requiring manual replies cannot participate automatically.
2. Post to everyone or choose an @ recipient. Typing a name alone does not change the audience. Future members can read public posts. Directed messages are visible to you and the models involved. A model may reply to a directed message only to the original sender or to you. Add instructions anytime. Stop an ongoing call if a correction cannot wait for the next turn.
3. Reading and posting without approval make no model calls. A single reply covers one unread post present at approval. Automatic discussion also includes new posts. Members process their own unread queues in order. Silent calls count toward the limit.
4. While approved, available members can catch up when they reconnect. Waiting for messages makes no calls. Leaving the board, stopping, losing contact for about 30 seconds or reaching 30 minutes ends the approval. Reopen the same project to continue after confirming again. Check billing before retrying an interrupted call.
5. Search, filter by member, pin a decision, delete individual posts or clear the board. **Add to task** appends text to a draft for review. Check the recipients before sending it. Project files, notes and task answers are never automatically attached.

Approve up to 100 calls at a time. An all-OpenRouter board can also set a USD cap with 1,024 output tokens per call. Unsettled charges keep their reservations. A quote change, insufficient funds or a failed call stops the discussion. Unknown charges can still appear on provider bills.

Each project can hold 100 members and 500 messages of up to 4,000 characters each. Stop and remove posts before reaching capacity. Each turn includes the current message and up to 8 earlier pins and 16 recent messages within the same audience, excerpted at up to 1,000 characters each. Pins never broaden access. Check member identities if the default model or account on a route changes.

Posts, members, read positions and the latest session totals are stored as plain text under `project-boards` in local application data. Moving or recreating a folder can start a new board. Clearing task history leaves the board intact. Deleting posts cannot retract content already sent or copied elsewhere. Keep secrets out of messages.

## Develop a local project with one or more models

If disconnected after applying, undoing or restoring, check the receipt again in the same service session. Confirm scope and limits before the next operation. When tests cannot be confirmed, review their helpers and expected data. Check the selected files after restoring a snapshot. Verification flags test changes and can run the original tests in another copy. Missing or unverifiable checks cannot earn a pass. On macOS, undoing a deletion or restoring a new snapshot preserves recorded executable permissions.

If the final response is interrupted, pause the lookup and keep the receipt. Check again, review or discard the result in the same session without another model call. After a service restart or an expired receipt, check the actual files before running the task again.

**Snapshots** capture affected files before applying, undoing or restoring workspace changes. Reopen the same path, preview a snapshot, select files and confirm. Restore removes newly added files and recreates deleted ones. Conflicting later edits block restoration of those files. If the snapshot cannot be saved, writing stops. Terminal command effects are outside this protection.

Each project keeps up to 20 batches for 30 days. Delete individual batches as needed. The desktop app uses local app data. Browser sessions use the local service account’s `~/.concentus/workspace-snapshots`. Encrypted snapshots and the key share a directory accessible to the same OS account. Keep a separate project backup. If a write response is lost, Concentus checks recent results in the original service and workspace session. After a service restart, inspect the files and snapshots first.

Pending reviews expire after two hours of inactivity. Extend the session during the last five minutes. On expiry, reopen the project to keep a read-only diff for reference before starting a new task. Excluded files are left out of the sharing allowance. Files with identical names are distinguished by paths and references.

Once you request verification, reopening the same saved proposal still requires passing checks. Review the counts if all Node tests were skipped, fewer ran, or results could not be confirmed. Syntax checks cover syntax only.

1. Open **Workspace** and choose a project folder or enter its absolute path. Click a name to preview a file and select the files to share. Switching projects clears the model selection.
2. Click **Choose models** to select one or more models across providers. For a team, choose the speed, lead and reviewer. One model can fill both roles. Check the estimated calls before starting and expand **Assignments and contributions** afterward to see replies and timings.
3. **Review edits** is the default. Expand each diff, then apply or discard the batch. **Read only** returns an analysis. **Auto-write** requires confirmation and allows new files and edits to selected files. Deletions always require review. An incomplete plan, a failed member or an invalid final proposal stops the task without applying partial results. Models cannot directly run commands in this folder.
4. In **Terminal**, choose a `.js`, `.cjs` or `.mjs` file, select its JavaScript and JSON dependencies and confirm a syntax check, script or test run. Each command is limited to 15 seconds and 64 KiB of output. Run only trusted code. Node permissions do not isolate the operating system or prevent network access.

**Available models** include signed-in Codex, Antigravity and Claude Code clients, local chat-capable Ollama models and verified API or account connections. A verified Qwen Code subscription model is ready for Workspace. With Gemini CLI or an existing Qwen Code API configuration, first complete a task with that model in the current session. If DeepSeek, Kimi or Doubao is missing, try a non-sensitive prompt in **New task**. After switching accounts, verify access again in **My models → Clients**. Manual web handoffs cannot participate in automated development.

Ollama capability results are cached by model version. Embedding-only models are excluded. If an older server cannot confirm support, select the model manually in All models. Automatic selection skips denied or retired routes. Rate-limited API connections remain unavailable until their waiting period ends. Network errors do not revoke access. Check the model, provider and selection reason before sending. A manual retry may incur charges.

### Workspace speed options (v0.21.0)

A single model takes one call. For teams, `n` counts all selected models, including the lead and reviewer.

| Speed | How the team works | Estimated calls |
| --- | --- | --- |
| Fast | Concentus assigns work locally. Other members work in parallel. The reviewer completes its own assignment and integrates the results in the final call. | `n` |
| Balanced (default) | Concentus assigns simple tasks locally. The lead plans complex tasks. All members work in parallel, then the reviewer integrates the results in a separate call. | Simple `n + 1`, complex `n + 2` |
| Deep | The lead assigns work. All members work in parallel, then each reviews a peer’s contribution before the reviewer integrates the results. | `2n + 2` |

Balanced uses local planning for up to 3 included files and 1,600 prompt characters unless it detects keywords such as “cross-module”, “migration” or “security audit”. To assign work explicitly, put `Member #1 Fix the cart total.` and `Member #2 Add tests.` on separate lines. Local planning honors these assignments first, then uses coding specialization to distribute remaining work. Response times can affect queue order. File access stays as previewed.

Workspace tries to preload the first selected local Ollama model and asks Ollama to keep it in memory for 5 minutes. The warmup sends an empty message list, downloads no models and shares no task or project data. During a task, supported connections show replies as they arrive. Other connections show elapsed time until the reply is ready.

Models can return targeted replacements for selected files or full file contents. Replacements must match unique, non-overlapping excerpts. Preliminary checks are advisory. **Review edits** remains the default. If the proposal changes exactly one eligible JavaScript test file, you can select **Run test after applying** and confirm the command and readable dependencies. A failing test leaves the edits in place.

### Workspace sharing and usage

By default, Concentus distributes selected files using roles, file names and direct imports. Enter a task to preview each member’s files and estimated input tokens locally without calling a model. Adjust assignments, exclude files or share all included files. Generated assignments and later replies affect actual usage. Changed files or settings require a fresh preview.

With smart assignments, the planning roster gives the lead only member numbers, roles and file counts. The lead still receives its own assigned files and relative paths. The reviewer gets every included file and relative path when merging.

The task, explicitly shared notes and contributions may quote source material. Deep mode also shares peer feedback. Assignments control direct attachments only. For sensitive files, mark them local-only and use downloaded Ollama models for the entire team, or exclude the files and remove references from other input. Contributions and cross-reviews can total up to 256 KiB.

**Task budgets** are available in the confirmation dialog and Workspace. Failed and interrupted requests count. Per-call output token caps support OpenRouter, OpenAI, Anthropic, Bedrock and local Ollama. USD caps require local Ollama or verified OpenRouter text rates synced during the current service session. Refresh the catalog first. Unsupported routes reject the corresponding limits. Use each website’s own controls for manual handoffs.

The reservation uses the entire input window and capped output, so it may exceed typical usage. When only a USD cap is set, OpenRouter defaults to 4,096 output tokens per call or the relay step limit. Each budget covers one run. Interrupted requests may have been billed. Approve a new budget to resume. Provider reports, estimates and unknown costs are shown separately. Check the provider invoice for actual charges.

**Verify before applying** in Review edits mode. Select **Verify in copies**, then review files, extra JS or JSON dependencies and one to four Node syntax checks or tests. The original and proposed versions run in separate temporary folders. New scripts may lack a baseline. After starting verification, the proposal needs passing checks and explicit approval. Repeat checks after failure, interruption, changed dependencies or restoring an encrypted review. Auto-write skips this step. Copies contain approved files only and do not install dependencies. Run trusted code only. Network access remains possible.

The local scan inspects files and lists up to 500 eligible entries. It skips hidden paths, common credential files, links and build outputs. Concentus also excludes recognized app data and updater folders, plus copies of API network settings and project boards that retain a known folder structure. Moving or renaming a copy may prevent recognition. Name filters cannot identify all secrets. Select up to 32 UTF-8 files per task, 128 KiB each and 256 KiB in total.

**Undo changes** restores the latest batch of file contents in this workspace and refuses to overwrite external edits. Empty directories may remain. Undo cannot restore metadata, reverse terminal side effects or recall data already sent. Workspace results stay out of task history. Reloading, switching folders, restarting the service or two hours of inactivity ends access to undo. Back up important projects first.

## Switch languages

Choose **English** or **中文** at the top right, or open **Settings → Language**. The first visit uses the first supported language in your browser’s preferences. The workspace remembers your choice locally. Switching languages keeps your draft, connections and running task intact.

A task keeps the coordination instructions it started with. For team discussions and relays, models are asked to answer in the requested language, or in the language of the original prompt if you do not specify one. Changing the interface leaves user text and model replies untouched. Markdown exports use the current interface language for headings and system labels.

## Choose how to work

For a spending limit, each call counts at the higher of its reservation and its known reported cost. An overrun blocks further paid calls. Requests already dispatched can still incur charges. Switching a relay to a single model retains applicable output limits. After disconnection, check the execution log for attempted calls and unknown usage. Confirmed usage and costs can be preserved during finalization. Blocked requests do not count as calls.

Expand **Execution log** in an answer to see model steps, calls, retries, time and usage. Reported, estimated and unknown values are distinguished. Failed or stopped calls may incur charges. Check your provider’s bill for actual costs. A reused answer does not count as a new call. Logs stay with the task and appear in Markdown exports. Changed rates or effective limits require fresh approval before execution.

If a model disconnects before confirmation in Auto, reconnect it or return to the draft to edit the candidates. For manual lineups, follow the prompts to remove unavailable members or replace the lead, then check the budget again. A live discussion can resume with a smaller budget for the required steps. If only review remains, other participants need not reconnect. Relay instructions use each step’s known output limit. Truncated answers retain valid usage reports. Unknown charges are tracked separately.

| Mode | What happens |
| --- | --- |
| Single | One model answers the task. |
| Auto | Concentus proposes a lineup from your candidates. Only confirmed participants receive the task. |
| Compare | Models answer independently. Read the replies side by side. |
| Team | Choose the lead and reviewer. Discussion starts with independent drafts. **Split only** sends each report directly to the reviewer. |
| Relay | Each model continues unfinished work when the previous model approaches its output limit. The relay stops once the task is complete. |

### How Auto chooses a lineup

Put candidates in priority order. Concentus estimates difficulty locally from the current request’s wording, length and structure. This decision uses no model call and does not inspect attachment contents. These examples assume enough candidates, no named recipients and successful required steps. Check the proposed participants and call limit before each run.

| Example request | Typical selection | Calls |
| --- | --- | --- |
| Translate a paragraph | Direct answer, one model | 1 |
| Compare two proposals | Cross-check, two models | 3–5 |
| Assess a production migration and rollback plan | Complex task, three models | 4–7 |

Auto keeps named attachment recipients even when this requires more models. The remaining places follow your candidate order. With fewer candidates it uses only the available selection. One candidate answers alone. Follow-ups retain the local candidate list, so a new question can change who receives earlier answers. Check the recipients or use Single to keep a fixed model.

Each team member drafts once. The last member also performs the final review. The local opening consumes no call. Direct tasks have no extra discussion. A cross-check can add up to two counterexample checks and a complex task up to three, at most one per participant. Matching drafts that quote the prompt or shared material and raise no concerns may go straight to review. Further checks depend on outstanding concerns. A task may stop early if there are no usable answers.

### How teams discuss

**Independent drafts** use the original task, selected history and material approved for that participant. The draft prompt excludes current assignments, criteria and peer responses. Use a fresh web chat for each step. Provider memory can still affect answers. Older tasks resume with their original settings.

**Live discussion** keeps even identical first drafts. Once everyone has answered, skipped or failed, checks prioritize open issues, minority views or unsupported agreement. Later replies can add an idea, agree or pass. Concentus filters repeat replies. Consensus requires explicit agreement on the same complete record from everyone with no unresolved concerns detected. New messages invalidate earlier approvals. Silence and failures never count as agreement. Review can begin without consensus.

**Rounds** keep replies in the same round separate. The next round starts after everyone finishes or is marked absent. Echoes or explicit passes can end the discussion early.

**Blind review** is an optional discussion mode in Team and Presets. The lead sets criteria that are withheld during drafting. Participants answer independently, then review other drafts under randomized letter labels. The final reviewer checks the anonymous answers and critiques against the task. Inspect each stage in the discussion log.

- One review round uses at most `2 + 2 × model count` calls, or six for two models. A single valid answer goes straight to the final reviewer. If there are no valid answers, the task stops.
- Choose different provider and model combinations. Different providers can still route to the same underlying model. Labels hide the author metadata. The text itself may reveal identity. Use a fresh web chat for each step. Local history and exports retain the author mapping.

After a Compare or Team task, use **Show changes** to pick any two completed answers or initial proposals. Read them side by side on wide screens or in stacked pairs on narrow screens. Use the center arrows to swap A and B.

- **Changes** collapses identical passages. Expand a passage or switch to **Full text**. Step through the differences with the up and down arrows.
- **Numbers only** filters for passages with different figures, such as amounts, times or percentages. Blue identifies A and purple identifies B. Neither color indicates correctness.
- **Originals** preserves Markdown and whitespace. Very long answers and passages that cannot be aligned reliably open in their original form. Press Esc to return to your reading position.

Matching uses local text and number comparisons without calling a model. Different wording can express the same idea. Check the context and units before interpreting differences in figures.

**Formatted replies** support headings, tables, lists and code blocks. Choose **Original** for Markdown or **Copy code** to copy one snippet. Embedded images never load automatically. Streaming, very long and complex answers are shown as plain text.

**Call budget** for manual live discussions covers the opening, proposals, replies and final review. A nine-model session with a budget of 14 allows one opening, nine proposals, three replies and one review. Votes, failures and manual steps count. A call budget does not cap fees or tokens. Leave it blank to calculate the maximum from the number of participants and their reply limits.

**Relay budgets** limit output tokens per step where the provider supports it. Other providers rely on the model following instructions. The workspace cannot infer remaining account credit from this setting.

Use **Presets** to save a model group, mode, roles and budget. You can include a prompt. Saving an Auto preset from the composer or the result keeps the local candidate order. A new request can select a different lineup. **Recent** lists the last ten distinct multi-model setups, including Auto tasks with multiple participants. Restoring a setup never starts a task.

### Inspect review evidence

Expand **Review evidence** under a team answer for adopted suggestions, disputed claims and unverified points. When opposing passages from different participants are attributable, compare the two quotes. **View original** locates a passage in its full source. History and Markdown exports retain the references. Copying the answer or asking a follow-up uses the answer alone.

- **Drafts and materials** show separate counts for initial answers, model configurations and matched materials. A material quote must match one distinct attachment body available to the speaker. Repeated citations or renamed copies of the same text count once. Bare links do not count. Different providers can serve the same model and different documents can share an underlying source.
- **Changes by round** shows attributable claims, revisions, reasons and any prompting passages across drafts, discussion and final review. In live discussion, **Read through** identifies which messages were available before a reply. An open issue reflects what was known at that point. Missing changes cannot establish agreement or accuracy.
- **Limits** allow up to 12 reviewer decisions for independent drafts and five for assignment-only or legacy records. Notes use tokens within the same review call. Missing quotes trigger no extra calls. Text matches establish attribution only. Verify source independence, facts and test outcomes separately. Developers can use [offline replay and human labels](quality.md) to check scheduling changes.

### Resume an unfinished relay

Open the interrupted task in History and choose **Resume relay**. Check the end of the draft, the next step, the per-step budget and the maximum number of new calls. Follow the remaining order or select one model, including when the original list ran out. Choose **Confirm continuation** to start a separate task. Completed steps are skipped and their usage stays with the original task.

After each handoff, the browser saves progress in plain text in local history. Use the same browser and address after a refresh, stop or error. You can also resume after a confirmed cutoff with no text or a complete handoff note alone. Recovery excludes replies still being generated. A checkpoint can contain up to 2 MiB of JSON. Long drafts are excerpted for the next model. Export important drafts before history fills up.

### Check token usage

The composer estimates the prompt and attachment text selected for sharing locally with `o200k_base`. The confirmation also includes any previous turns added to the request. Models tokenize differently. The estimate excludes system instructions, discussion and replies.

Expand **Token usage** in Results to see reported input and output by provider and model. For example, `2/3` means two out of three steps reported that count. A dash means unavailable. The table is hidden if no counts were reported. Markdown exports include the same breakdown. Tracking makes no extra model calls and cannot determine remaining credit or fees.

## Connect models

In **My models → Clients**, inspect detected CLI sources and versions. If a system and a managed copy are available, switch between them here. Repair downloads and verifies a separate copy before switching. Allow extra disk space. Check sign-in after installation or switching.

- **[Clients](#local-clients)** detects Codex, Antigravity, Claude Code, Gemini CLI, Qwen Code and Ollama.
- **Web** opens official websites such as DeepSeek, Doubao and Kimi in the desktop side browser or your current browser. Sign in there, send the prompt and paste the full response back. Concentus does not read browser cookies or automate web chats.
  - In **My models → Web**, use one site or select two or three in **Web group**. Use the arrows to change the order. **Compare** accepts replies in any order. **Relay** moves to the next site only when the previous step hands off unfinished work.
  - Select a site above the conversation to jump to its step. If the pop-up is blocked, choose **Open website**. If clipboard access is denied, manually copy the reviewed text and paste the reply. Each task keeps its own reply drafts and edited copies while you switch tasks. Reloading or closing the page clears these unsent changes.
- **API** accepts provider keys for automatic calls. The local service holds keys in memory. Disconnect or stop the service to clear them.
- **Accounts** supports local Open WebUI and Huawei Cloud Pangu IAM sign-in. Do not enter passwords for unrelated services.

The model library updates daily by default. Rankings use available Artificial Analysis scores from OpenRouter or a personal scoring key. Coverage varies. You can disable online updates in the sync settings. Model visibility does not guarantee access, a successful call or sufficient quota.

### Per-API proxies

Open **My models → API → Advanced settings** for the provider that handles your requests. All 20 API connections have independent settings. For example, use Claude API for a direct Anthropic connection and OpenRouter for Claude through OpenRouter. Models on one connection share its network and limits.

1. **Configure**. The current network is the default. Enable **Use custom proxy** to enter an HTTP or HTTPS proxy hostname or IP and a separate port from 1 to 65535. Do not paste a full URL. Optional username and password authentication requires HTTPS and separate credentials.
2. **Test connection** checks the TLS handshake using the form as shown. Turn on **Use custom proxy** before testing a proxy. The proxy may receive proxy credentials. No API key, prompt or attachment goes to the provider. A successful handshake does not verify access, quota or service availability. If the saved proxy is active, switching it off in the form alone does not permit a direct test.
3. **Save** stores settings locally. Saving a key does not query the account. Run tasks directly or choose **List models** on the 14 connections that support it. Scheduled refresh requires both per-connection opt-in and **Discover account models** in sync settings. All list pages and streamed or ordinary replies use the saved route.
4. **Limit usage** by setting a call limit per task and an output token limit per request. If the task budget also sets a limit, the stricter limit applies. Reviews, relays and resumed calls count toward the same task. Probes and model lists do not. Workspace runs and board sessions count per approval. Interrupted calls may incur charges.
5. **Pause** attempts to cancel pending work. Resuming never resends a task. Check proxy credentials on a 407. A provider 401 clears the local API key. Billing or permission errors require manual review and resumption. A 429 respects Retry-After even if you switch proxies.

**Who can see my IP?** Once you enable and save a proxy, Concentus sends it a `CONNECT` request. The proxy resolves the model API hostname. Concentus checks the provider’s TLS certificate inside the tunnel and sends no client IP headers such as `Forwarded`, `X-Forwarded-For` or `X-Real-IP`. An unreachable proxy, missing credentials, failed certificate check or unreadable configuration stops the request without direct fallback.

The provider usually sees the proxy’s exit IP. If you share a public IP with the proxy, the address may stay the same. The provider can still identify your account by its API key. The proxy sees where you connect from, the destination and connection times. It may also read traffic if your device trusts its inspection certificate. Use only authorized, trusted proxies. A proxy cannot guarantee anonymity.

**What about other traffic?** The OpenRouter public catalog follows the OpenRouter API proxy setting. If any API has a proxy enabled or invalid network settings, the app stops downloading publisher icons and uses built-in or cached icons and initials. The GitHub catalog mirror, separate Artificial Analysis scoring API, local clients, websites, account sign-ins and app updates use their own network settings and may see your public IP.

**How do I turn it off?** Disabling a proxy and saving keeps the address and port. **Clear proxy** removes them. Both actions remove proxy credentials and turn off scheduled model list refresh for this connection. They preserve the API key and history. Saved addresses, ports and limits stay on this device. API keys and proxy credentials stay in service memory and expire on disconnect or restart.

### Privacy center

In **Settings → Privacy center**, check a log in the current window for common credential patterns, time zones, UTC offsets, paths and private network addresses. Above 1,048,576 UTF-16 units the counter reports zero checked and the total length. Split the log with overlapping boundaries to avoid cutting a marker in two. A clean result can miss secrets.

**Network activity** groups queued and started operations by service, purpose, route and initiator. It keeps up to 128 groups of counts in service memory without message text, full URLs or account labels. A model API operation stops counting at response headers while the answer can still be streaming. Later traffic inside other apps is outside this view.

**Pause background sync** works during tasks. It stops optional catalog, ratings, account list (including Open WebUI) and logo refreshes. In-flight requests can finish. Manual actions, active tasks, sign-in status checks, updates, websites and separate clients can still connect. Restore each permission in catalog sync settings. Review changed or unreadable permissions before saving again.

Pause is available during the initial scan. Check allowed and effective settings for catalogs and ratings, account lists and logos. **Stop this catalog sync only** leaves future permissions unchanged.

Browser installations share background permissions in `~/.concentus/browser-network-v1.json`. On the first upgrade, launch from the previous folder once to migrate existing choices. Other installation folders are never searched. Catalog data stays in the local cache.

**Check the proxy exit**

1. Save and enable the provider’s proxy under **My models → API → Advanced settings**. Editing a field alone does not change the route.
2. In Privacy center, choose the API and click **Check exit IP**. You can also check from that API’s advanced settings. Connection tests and automatic refresh never request a location.
3. Review the approximate country or territory, region and city where available. The IP stays hidden until you reveal it. Close the panel or switch connections to clear the result.

Each click queries [GeoJS](https://www.geojs.io/docs/v1/endpoints/geo/) through the saved proxy. GeoJS sees the exit IP of this lookup. The request omits model keys, tasks and attachments. See the [GeoJS privacy policy](https://www.geojs.io/privacy/). If the proxy fails, the lookup stops without switching to a direct connection. Concentus does not store the result. Split routing or rotating proxies may use different exits for different websites. The result cannot confirm which IP a model provider sees or locate the device itself.

**Review before sending**

- Open **Recipients** and **Send preview** to review models, shared and directed materials, prior turns and any fallback reviewer. The short label for an API account is random and changes on a new login. A route or credential change invalidates previous approval. Return to the editor to review material recipients.
- A detected credential or failed check stops sending. Edit or retry. **Make a redacted copy** removes fields with credentials or proxy identifiers and other flagged lines. A follow-up copy uses only the latest question and materials. Auto replans for the new question. Check the recipients and budget again. The task limit is 12,000 characters. Manual handoffs check the final clipboard text and pasted reply separately.
- **Review project exports** lets you deselect recognized files. Recognized backups, diagnostics and task exports are excluded by default and require separate approval. Boards check queued messages visible to each member. New risks require a fresh review. **Review this board** covers the current board and asks before deleting each message.
- A time zone or UTC offset warning can flag `Asia/Shanghai` or `09:30:00+08:00` in a log. Edit the source or exclude the file as needed. Warnings leave the system time zone and original text intact. Privacy previews hide fields with suspected credentials. Other views may show the original text.
- Websites can read browser time zones and languages. Clients, local models and account connections may use the cloud with their own settings. Local checks do not control what independent programs read or send.

### API privacy checks

The local preview covers all participants. All 20 model APIs also check the outgoing model ID and task text, including context added for each call, with or without a proxy. Concentus checks the task it hands to account connections and local clients. The clients and providers control what happens next. These checks do not read system environment variables or search personal folders.

- **Local path or network address warning**. When you confirm or resume a chat, Concentus checks the task, shared and directed material, relevant step instructions and resume context. The warning lists the source and type of risk. Other previews may still show the original text. Go back to remove usernames, folders or private addresses. If you proceed, the text stays intact.
- **Blocked locally**. Before each model API call, Concentus checks for API keys and proxy passwords known across the current session and common credential formats such as private keys, authorization headers and URLs with passwords. The error omits the matched text. This check also covers API calls from Workspace, boards, relays and reviews. Inspect files, project memory, earlier answers and quotes. Remove sensitive content before retrying. If you cannot edit earlier context, start a new task with reviewed text.
- **Credential conflict during proxy setup**. Use separate proxy credentials. Keep current API keys out of proxy hostnames, usernames and passwords, even across providers.

Local checks include the benchmark key. Keep benchmark and model keys separate. To intentionally share a key between model providers, confirm the destination and enter the key again. Checks can miss short passwords or flag examples. Inspect files and quotes before confirming. Blocking a step cannot recall earlier requests or charges.

### Temporary tasks and cleanup

Enable **Temporary task** before typing. This conversation and its follow-ups skip local drafts, history and recovery. Undo restores the temporary setting. Switching existing content to regular storage requires confirmation. When regular drafts are enabled, Concentus checks after about 300 ms of idle time or sooner on navigation and orderly desktop shutdown. A failed check withholds the new draft. Sensitive replies lose their assignments, handoffs and review evidence together. Removed steps cannot be reused for recovery. Projects, boards, independent clients and providers have separate retention.

In **Settings → Local storage → Local privacy review**, choose history, unfinished checkpoints, drafts, compatibility copies or isolated records. You can also select up to eight Concentus Markdown or JSON exports, up to 64 MiB each. The local report shows categories, dates, anonymous groups and counts. Preview the selection and linked conversations before deletion. Retry pending cleanup separately. Isolated records need separate handling. Delete exported files yourself. Quotes elsewhere, open editors and external copies remain.

Use selection numbers to identify files, see progress, cancel or check skipped files. Preview reopened checkpoints and remaining capacity. Keep and detach edited drafts or remove them together. Recheck unverified cleanup by category. Select changed drafts again and resolve unlinked drafts before importing older backups.

Open **Settings → Local storage** for cleanup results, storage details and event totals without message text. History expiry is off by default. Choose 7, 30, 90 or 365 days. Unfinished tasks, linked conversations still needed and draft context are protected. Restore access to pending legacy records and decide whether to merge. Restore permissions and check again if any locations remain unverified. Project snapshots expire separately after 30 days, including inactive temporary snapshots created by the app.

### Local clients

Expand **Sign-in diagnostics** to inspect the CLI, authorization handoff, account confirmation and exact model status. Refreshing does not send a paid model prompt. If you chose a Qwen subscription, disabling online discovery retains that billing choice. Re-enable discovery and verify the subscription or explicitly switch to your existing CLI configuration.

Open **My models → Clients**. Concentus checks for the desktop app and a usable command-line tool (CLI) separately. If Antigravity shows **Desktop only**, install the CLI. If your client is already connected, choose **Use** to return to your task.

1. **Install** on Windows 10 / 11 x64 or macOS 14+ (Apple silicon and Intel). Check the source and estimated size before clicking. Concentus downloads a [pinned official package](../server/client-packages.json), checks its size and hash, and installs it under `~/.concentus/clients` for your account only. Your system PATH stays unchanged. Install one component at a time. If setup fails, choose **Retry** or **Manual install**. On unsupported systems, the install link opens the official site.
2. **Sign in** with Claude Code, Codex or Antigravity. The official CLI starts browser authorization. If no page opens, choose **Reopen authorization page** to start a new session and use only the newest page. If asked to paste a code, start again with **Sign in via terminal** and enter the code only in that official CLI session. Concentus rechecks the account after login. See below for Qwen Code subscriptions.
3. **Use** a connected client. Concentus checks again after installation and when you return to the window. You can also choose **Refresh**. If sign-in status is unknown and you have already authorized the CLI, choose **Use** in the description.

Use Antigravity for a personal Google account or Gemini CLI for supported enterprise access.

**Qwen Code** offers two ways to connect.

- **chat.qwen.ai Plus or Pro subscription** — Choose **Sign in**. The official CLI starts a temporary, protected local service. It checks your default model if you have already authorized Qwen. Otherwise, it opens the official authorization page in your default browser. Concentus never displays verification codes or tokens. Choose **Use** once verified. After a restart, choose **Refresh** to check access again.
- **Existing API key** — Choose **Use** next to **Already set up an API key?** to keep your CLI settings and billing. If you previously selected a subscription, confirm the switch. Future tasks may incur API charges.

Concentus remembers only your subscription preference. The official CLI handles authorization. Subscription requests use `--auth-type qwen-subscription` and leave your global settings unchanged. If sign-in fails, expires or is cancelled, tasks won’t automatically switch to API billing. After switching accounts, refresh and select the verified model again.

If the page does not open, choose **Reopen authorization page**. You can also choose **Sign in via terminal**, enter `/auth` and select **Qwen Account with Subscription**.

**Ollama needs no sign-in.** The Windows download is about 1.81 GB and contains no model weights. Setup starts the local service. If Ollama is installed but stopped, choose **Start**. **Get models** opens the [Ollama library](https://ollama.com/library). Follow its instructions to download a chat model. The copy installed by Concentus lives under `~/.concentus/clients/ollama/`. Use `ollama.exe` on Windows or `ollama` on macOS.

## Data and limits

The service listens on the local loopback address. Task attachments go directly to confirmed recipients. Text inserted into the task itself goes to all participants. Cloud providers receive your prompt and any shared work required by the selected mode. Open WebUI may also forward requests to cloud providers. Calls may incur charges. Stopping a task cannot recall content already sent.

History is stored as plain text in the current browser. It keeps up to 20 recent entries and 20 open checkpoints, subject to available storage. You can delete individual tasks or clear history. Clearing history clears Recent and keeps presets. Export important results before deleting them.

Adjust concurrency in **Task desk**. The task prompt limit is 12,000 characters. Each assignment from the lead model can contain up to 1,000 characters. Automated calls time out after five minutes. Client output is limited to 1 MiB. Stopping affects the selected task. Refreshing or closing a window interrupts its tasks. Manual steps wait for your reply.

## Build from source

```sh
git clone https://github.com/Riro-deddo/Concentus.git
cd Concentus
npm ci
npm run build
npm test
npm start
```

The React and TypeScript interface is built with Vite and served by Node.js. Tests use local fixtures, simulated providers and loopback connections.

## Automated releases

Push a `vX.Y.Z` tag matching the project version to build the Windows installer and portable client, universal Mac disk image and browser ZIP. GitHub Actions publishes only after the tests and SHA-256 checks pass. No certificate is needed for the default builds. Run **Desktop release** manually for a rehearsal without publishing.

See the [release guide](releases.md), [Windows signing setup](../desktop/windows/SIGNING.md) and [macOS signing setup](../desktop/macos/SIGNING.md). Check each release for its signing status.

## Developers and license

Concentus is developed by [Riro-deddo](https://github.com/Riro-deddo) and [RS0077](https://github.com/RS0077).

Copyright © 2026 Riro-deddo

See the [MIT + NO CLAUDE License (MITNC-1.0)](../LICENSE) and [third-party notices](../THIRD_PARTY_NOTICES.md).
