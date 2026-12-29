# Vector

Virtual Engineering Companion for Task Optimization and Research

A personal Windows desktop app for folder-based projects, agent teams and remote access. Open [the guide](GUIDE.html) for the walkthrough.

## Install

Download **Vector-Setup-<version>.exe** from the repository's Releases page (or from the latest *Windows installer* run under Actions) and run it. It installs for your account only, adds Start menu and desktop shortcuts, and opens Vector when it finishes. On first start a setup wizard asks which modules you want (plots, web browser, 3D CAD, PCB design, slicer, printer control, LaTeX). Add or remove them later in **Settings > Modules** (the puzzle icon at the bottom of the sidebar, or **New panel > Modules…**). See [docs/MODULES.md](docs/MODULES.md) and [docs/INSTALLER.md](docs/INSTALLER.md).

## Development

Use Node 24 on 64-bit Windows with the .NET Framework 4 compiler, Edge or Chrome, Git and OpenSSH. From PowerShell run the following.

```powershell
npm.cmd ci
npx.cmd playwright install webkit
npm.cmd test
npm.cmd run smoke
npm.cmd start
```

Double-click **Vector.cmd** for subsequent launches. Rebuild after editing source. The browser UI and desktop UI use the same React source.

## Windows startup

The first normal launch enables **Start with Windows** for your account. Vector starts in the system tray after Windows sign-in. **X** quits Vector, after asking first if tasks are still running. When Vector started in the background, click the tray icon or launch **Vector.cmd** to open the window. Right-click the icon to change **Start with Windows**, **Pair browser**, **Disconnect all browsers**, or **Quit Vector**. Isolated tests skip tray setup and startup registration.

## Import projects

Use **Projects → Import from Claude or Codex** in the desktop app. Discovery is read-only and requires no provider calls. The importer reads recognized local Claude Desktop, Cowork, Claude Code and Codex metadata. Codex uses its local desktop state and SQLite indexes. Cloud-only projects are outside this scan. Local formats are version dependent. Claude project and conversation exports can also be selected as JSON files or a ZIP with up to 96 MB of relevant JSON.

Folders are linked in place, so changes made through Vector affect those same files. Folderless projects are created in Documents under Vector Imports. Optional exported documents become text files. Importing selected chat snapshots and instructions makes them available in the local Vector profile and to paired browsers. A repeat import skips existing snapshots. Very long local transcripts are limited to the most recent 500 usable messages with additional size limits. Provider credentials, settings and approvals are never migrated.

## Chat permissions and task limits

Choose a mode next to the model in each chat. Under **Project settings**, the default for new chats applies across the installation. Existing chats start with Auto under their previous folder trust and saved command rules. The Team switch controls delegation separately.

| Mode | What Vector allows |
| --- | --- |
| Plan | Inspect permitted project files and delegate planning. Blocks edits, memory changes, commands, browsing and desktop actions. |
| Auto | Edit authorized files directly. In untrusted projects review once or grant folder access to the chat and its workers. |
| Manual | Review each edit and command, including commands saved for the project. |
| Full Access | After explicit confirmation, approve files, commands, browser, desktop and memory without asking for this chat and its workers. Restricted paths stay blocked. Requires confirmation per chat, so unavailable as a global default. |

Workers inherit a ceiling from their coordinator. Switching modes expires pending approvals. Started operations can finish. Switch away from Auto to clear a chat folder grant. Existing path protections, provider sandbox restrictions, sensitive sharing checks and host permissions always apply. Command grants are project-wide. The chat policy controls agent actions. Direct user tools such as the file editor and Terminal remain independent.

Vector pauses direct chats after 40 model rounds and delegated workers after 24. Choose **Continue** in the paused thread to grant a new turn, or type more specific instructions. A repeated action or recurring unchanged reads can pause earlier. Prior tool output is excerpted in model context while saved history stays intact.

## Vector Lab

The pinned maintenance project uses [the maintenance prompt](VECTOR-LAB.md) as its project instructions. To initialize it, choose Set up Vector Lab… in the Feedback form or Your reports and pick your Vector source folder, or quit Vector, build it and run `node scripts/setup-lab.mjs` once. The setup script preserves an existing Lab and its preferences.

Captured errors and feedback reports become Backlog cards on the Vector Lab **Board**, so its scrum (or auto scrum) handles them like other work. Errors are grouped by operation, area and error category; a card holds only those labels, the count and the last-seen time, never raw errors, prompts, file contents or credentials. A repeat updates its card instead of adding one. After a card is merged or deleted, the next occurrence files a new card. A feedback card holds the report as the person wrote it, its sanitized context and a `Feedback #<id>` reference; screenshots stay in Your reports. Errors and reports recorded before a Lab exists are filed when it is set up. Model work uses the selected provider plan, and file, tool and command permissions still apply. Fixes require testing and a separate deployment.

## A tour of the code

Vector has a second space, **Learn**: switch to it at the top of the sidebar and a tutor finds what you already know, maps the ideas to your goal and teaches them one at a time. See [docs/LEARN.md](docs/LEARN.md).

The third space, **Life**, shows the day from your own self-care site, also offline. See [docs/LIFE.md](docs/LIFE.md).

For a guided walk through a message's path, read [docs/HOW-VECTOR-WORKS.md](docs/HOW-VECTOR-WORKS.md). Every addition follows [docs/DESIGN-STANDARD.md](docs/DESIGN-STANDARD.md): tool-call shapes, UI pieces, error handling, and the built-in Feedback system that sends reports to Vector Lab.

- **UI** — React calls a small request and event interface in shared.ts. Electron exposes it from an isolated preload. The browser client uses same-origin requests and an event stream.
- **Engine** — engine.ts owns threads, approvals, permission modes, teams and the run lifecycle. turn-runner.ts runs one model turn: tool handlers plus the native loop (provider tool calling) and the JSON fallback loop. Tools are defined once in actions.ts, and prompt.ts builds the system prompt from them.
- **Providers** — providers.ts gives Claude Code (Agent SDK, persistent per-thread sessions) and the Codex App Server (dynamic tools) Vector's tools natively, with their own tools switched off. Local Ollama uses the JSON loop. Stop aborts the turn and its workers.
- **Storage** — store.ts uses node:sqlite: project rows, append-only message rows (schema 2, migrated on open), preferences and text revisions. Writes use content hashes. The database is local and unencrypted. Environments are selected file copies with independent trust and review. They are not VMs.
- **Tools** — tools.ts handles browsers, commands and SSH. commands.ts decides which commands can be saved. desktop.ts limits access to selected controls through a short-lived .NET accessibility helper. schedule.ts runs in the desktop process.
- **Web** — web.ts checks host, origin, session, loopback transport and permitted operations. All paired clients are trusted operators of this one computer. No multi-user separation is provided.

## Private browser access

Access is limited to your Tailscale network. Vector starts a Tailscale Serve TCP forwarder on tailnet port 443 and handles TLS on a random loopback port. It retries after service failures and leaves conflicting mappings untouched. If the site is offline, sign in to Windows, wake the PC, check the tray status and confirm both devices are connected to Tailscale.

Use **Pair browser** on the PC. Within ten minutes of code pairing, optionally choose **Connections → Add passkey** in the browser to sign in again after clearing cookies. Session cookies last 365 days, with expiry renewed on use at most once a day. SQLite stores session token digests. Sessions survive restarts. **Sign out** ends only the current session. **Disconnect all browsers** revokes every session and removes all passkey registrations.

The desktop reads %LOCALAPPDATA%\Vector\web.json with fields ip and host. The IP must belong to the Tailscale network interface. Production requires matching key.pem and cert.pem under the sibling tls directory. The renewal script is specific to the configured Vercel domain. It uses the official CLI installed in %LOCALAPPDATA%\Vector\cli, and never reads Vercel tokens. Protect that directory and never commit credentials. No web service runs for the isolated test profile.

## Testing

The integration suite uses temporary profile folders, fixture model replies, offline DNS mocks where applicable, and a local browser fixture. Browser tests cover mobile pairing, events, origin checks and logout. The Electron smoke test starts the actual app and verifies the demo, context, local command output, scheduling, views and restart. Live cloud inference and real SSH administration require your own accounts and are excluded from the test suite.
