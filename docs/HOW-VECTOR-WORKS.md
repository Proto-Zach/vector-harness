# How Vector works

This is a guided walk through what happens when you send a message, written for learning. Each section names the file to open next.

## 1. A message arrives

The UI talks to the desktop process through a small request interface (`shared.ts`). The Electron window uses an isolated preload, and the browser client over Tailscale uses HTTPS requests plus an event stream (`web.ts`). Either way the request reaches `main.ts`, which calls `Engine.run` in `engine.ts`.

`Engine.run` does four things:

- It records the run in `active`, the map of threads that are working. Stop uses this map to abort a thread and every worker it started.
- It appends your message to the thread.
- It calls `work`, which hands the turn to `runTurn` in `turn-runner.ts`.
- When the turn ends, it appends the answer (or a pause or error notice) and saves.

## 2. One turn, two loops

`turn-runner.ts` holds one model turn. It has three parts:

- **`perform`** runs a single tool call: list, read, search, edit, write, command, browse, memory, desktop, delegate, team, ask_lead or progress. Every safety check lives here or in the engine methods it calls: path checks, approvals, permission modes and the loop detector. Because both loops go through `perform`, the rules are identical whichever loop runs.
- **The native loop (`nativeTurn`)** is used for Claude and Codex. Vector gives the provider its tools as real tool definitions, and the provider runs its own multi-step loop, calling back into `perform` for each tool. One provider process handles the whole turn. For Claude the session stays alive between messages (see section 4), so later messages only send the new text.
- **The JSON loop** is the fallback for local Ollama models, or if a provider refuses native tools. Vector asks the model to reply with a JSON object such as `{"vector":1,"tool":"read","args":{...}}`, runs it, appends the result and asks again. Each round is a fresh request with the history rebuilt by `historyFor` (`turn.ts`).

**Why two loops?** Native tool calling is faster, streams cleanly and lets the model plan several steps itself. The JSON loop still works with any model that can follow instructions, so nothing breaks when a provider can't do native tools.

## 3. Tools are defined once

`actions.ts` is the tool catalog:

- `specs` is each tool's argument schema (zod). It validates calls on both loops and becomes the JSON Schema sent to Claude and Codex.
- `descriptions` is what the native loop shows the model.
- `signatures` is the compact form listed in the JSON loop's prompt.
- `offered()` decides which tools a turn gets. Only a team coordinator gets delegate and team, only workers get progress and ask_lead, and desktop appears only while a window is shared.

File tools are built to keep turns cheap. `read` pages long files (`offset`, `limit`) instead of returning them whole, `search` finds code with a regular expression, and `edit` replaces one exact piece of text so a one-line change doesn't make the model rewrite the whole file. `write` is for new files and full rewrites, and it refuses to replace a file the model has only seen part of.

`prompt.ts` builds the system prompt from those pieces. TypeScript requires a description and a signature for every tool, so a new tool can't be half-added.

## 4. Providers

`providers.ts` talks to three backends. None of them uses an API key: Vector drives the subscription CLIs you are already signed in to.

- **Claude Code** runs through the Claude Agent SDK. Vector's tools are an in-process MCP server (`createSdkMcpServer`), and every built-in Claude tool is switched off. A `ClaudeSession` stays open per thread and closes after 55 idle minutes (a subscription keeps the prompt cache for an hour), on Stop, on an error or when Vector quits. At most 8 sessions stay open; past that the least recently used closes. Project memory and the permission mode are sent apart from the system prompt (`context`), so changing them reaches a live session as a short message instead of restarting it.
- **Codex** runs `codex app-server`, which speaks JSON-RPC over stdin and stdout. Vector registers its tools as `dynamicTools` with `isolatedDynamicTools`, so Codex's own shell and file tools stay off. When Codex wants a tool, it sends `item/tool/call` and Vector answers with the result. A `CodexSession` keeps the App Server and its (ephemeral, in-memory) Codex thread alive between messages the same way, so a follow-up sends only the new message and Codex compacts its own history.
- **Ollama** is a local HTTP API on port 11434, used through the JSON loop. Vector sets `num_ctx` from the model's own window (up to 16K tokens), because Ollama's default is small and drops overflow silently, and it shrinks the replayed history to fit.

Replayed history (`historyFor`) is plain text, each entry wrapped in a tag named from the thread, rather than JSON, which escapes every newline and quote. Long tool output keeps its start and end and drops the middle, since errors usually come last. The Usage panel shows how much input came from the provider's prompt cache.

The tests replace each provider with a script (`claudeRuntime`, `codexProcess`, or a fake `infer`), so the whole engine runs in CI without any accounts.

## 5. Safety: modes, approvals and pauses

- **Permission modes** (`permissions.ts`) are set per chat: Plan, Auto, Manual or Full Access. `policy()` answers allow, ask or deny for each tool call. Workers can never exceed their coordinator's mode, and review jobs start in Plan mode.
- **Approvals** (`Engine.ask`) put a card in the UI and wait for your answer. If permissions change while a card is open, the card expires and the turn pauses, so an old approval can't be used under new rules.
- **Pauses** (`Pause` in `turn.ts`) stop a turn cleanly without failing it. A turn pauses at the step limit (40 steps, or 24 for workers), when the loop detector catches a repeat, when Plan mode blocks an edit, or when permissions change. On the native loop a pause also stops the provider. Otherwise the model would see it as an ordinary error and could keep going.
- **Commands** (`commands.ts`) can only be saved as "always allow" if they are read-only, checked against an allowlist of verbs.

## 6. Teams

When team mode is on, the first thread is the coordinator. Its tools work like this:

- **`delegate`** starts 1 to 10 workers (at most 10 running per project), each a normal thread with its own model. It waits until every worker has finished or one of them asks a question.
- A worker can post **`progress`** notes, which show on its card, and can ask the coordinator a question with **`ask_lead`**. The coordinator answers with **`team reply`**, then calls **`team wait`** to collect the rest.
- When the coordinator's turn ends, Vector answers any open questions with "continue with your best judgment" and waits for the remaining workers, so none is left orphaned.
- A worker's result lists the files it changed. Whether those changes get a read-only review job is a project setting in the team dialog (`Project.review`, `team-models.ts`): by default only risky or large changes (security, data deletion or migration, payments, concurrency, public interfaces, roughly 200+ lines) are reviewed; "Every change" restores the old always-review behavior and "Only when I ask" turns it off. When the team spans more than one provider, the review goes to a teammate from the other provider.
- Worker model defaults (`team-models.ts`): each teammate is labelled small, standard or large from its name (Haiku, mini, nano, flash and local Ollama models are small; Opus, max and pro are large). The coordinator is told to pick the smallest teammate that can do a job, and a delegate job that omits `model` goes to the team's smallest model.

The code for all of this is in `Engine.delegate`, `teamWait`, `askLead` and `settleCrew` in `engine.ts`.

### Board

Each project has a kanban board (`board.ts`, the Board tab, and the `board` tool). Cards are numbered K-1, K-2, ... and move through **Backlog → In progress → Review → PR open → Merged**. A delegate job with `card` set links the worker to that card and moves it to In progress. When the worker finishes, the card moves to Review, or is marked blocked if the worker paused or was interrupted. A card reaches PR open only through `board pr` with a GitHub pull request URL. In Plan mode agents can only list cards and add them to the Backlog.

A **scrum** gives the coordinator the ready cards (up to the free worker slots). The coordinator picks a teammate model for each card and delegates it. **Auto scrum** runs a scrum on a timer (`Board.tick`, every 15 seconds from `main.ts`, together with the scheduler). It records the coordinator's mode when it is switched on, and its workers never run above that mode or the coordinator's current mode. Switching it on in Full Access needs confirmation. Scrum skips a card after 2 failed attempts until you unblock it.

## 7. Storage

`store.ts` keeps everything in one local SQLite file, `%APPDATA%\Vector\workspace.sqlite`:

- `projects` holds settings and thread metadata, one row per project.
- `messages` holds each thread's messages, one row per message. New messages are appended, so a save only writes what changed. The schema version is in `PRAGMA user_version` (now 2). Older databases are migrated when they are opened.
- `versions` keeps the previous content of every file Vector edits.
- `preferences` holds app-wide settings, such as the default permission mode.

File writes check the content hash from the last read, so Vector never overwrites a file that changed underneath it.

## 8. The workspace and panels

The right side of the window is a dockable workspace (`panels/workspace.tsx`, built on dockview). Every tab in it is a panel: threads, a single chat, context, a plot, a live browser, the tool tabs, and tools added later such as CAD, PCB and the slicer. Drag a tab to split the area or to group tabs; the layout is saved per project in the window's local storage.

- `panels/contract.ts` is the contract every panel follows. A `PanelKind` names the panel, its React component, its starting state and the **commands** agents may run on it. Each command declares its effect: `view` (screen only, always allowed), `edit` (follows the write rules) or `share` (sends what the panel shows to the model, asks below Full Access).
- `panels/registry.ts` lists the kinds. Adding a tool is one import and one entry.
- `services.ts` is the main-process half. A panel that needs Node or a native program registers a service and calls it with `host.service`. Paths go through `ctx.resolve`, which refuses anything outside the project.
- `panel-host.ts` owns the live browser panels (Electron views placed over the panel) and the bridge agents use.
- **Windows.** Drag a tab outside Vector, or press the window button on a group, and the panel opens in its own window; close that window to bring it back. The desktop app loads from `vector://app/` rather than `file://` so these windows are same-origin with the app (dockview requires it). A window runs no code of its own: the panel's DOM moves into it and keeps running in the main renderer, and a browser panel's native view moves with it.
- Agents get one tool, `panel`: `list` (open panels, kinds and their commands), `open` and `command`. The engine asks the window, the window answers through `panelReply`. The tool is offered only while the desktop window is open, and only for the project shown in it. A command may answer `{text, image}` with an image data URL; vision models receive the picture (Claude as an MCP image block, Codex as an input image), other models get the text.

Work is one of three spaces. Learn (`docs/LEARN.md`) and Life (`docs/LIFE.md`), which shows a private self-care site and does background jobs for it, replace the sidebar and main area while Work stays mounted behind them.

## 9. Where to start reading

1. `engine.ts`, the `run` method.
2. `turn-runner.ts`: `perform`, then `nativeTurn`.
3. `actions.ts` and `prompt.ts`.
4. `permissions.ts` and `turn.ts`.
5. `providers.ts`: `ClaudeSession`, then `codexAgent`.
6. The tests that match each file. `agent-loop.test.ts`, `team.test.ts` and `permissions.test.ts` read like specifications.

## 7. Steering a working thread

While a thread works, the composer turns into a steering box. A message sent there doesn't wait for the turn to end (`Engine.steer`):

- It waits in the run's `steer` queue and shows above the composer.
- After the agent's current tool call, `takeSteer` moves it into the thread as a user message marked "Sent while working". On the native loop it is also appended to that tool result, so the provider's own loop reads it at once. The JSON loop rebuilds history each round, so the message just has to be in the thread.
- A coordinator blocked in `team wait` or `delegate` wakes up, so it can act on the message or pass it to a worker with `team reply`.
- If the turn ends before another tool call, the waiting messages start the next turn. If you press Stop, they stay in the thread for your next message.
