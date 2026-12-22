# Vector design standard

This is the baseline for everything added to Vector: agent tools, panels, services, UI and error handling. When code and this document disagree, either fix the code or change this document in the same pull request. Section 8 is the checklist a change must pass before it merges.

Each rule says why it exists. If a rule gets in the way, the reason tells you whether it still applies.

## 1. Principles

1. **One way to do each thing.** A second way to show an error, name a path or call a tool is a second thing to learn, test and theme. Reuse the existing piece, or replace the old one everywhere.
2. **Agents and people use the same tools.** A panel command an agent runs goes through the same code as the button a person clicks. Then a fix or a permission rule covers both.
3. **Least authority.** A tool asks for the smallest effect that does the job (`view` before `edit` before `share`). Paths stay inside the project.
4. **Fail loudly, recover quietly.** Every failure is visible to whoever caused it, in words that say what to do next. Expected outcomes (a cancel, a denied approval) are not failures.
5. **Private by default.** Nothing a person typed, opened or owns leaves the machine unless they chose to send it. Diagnostics carry categories, not content.
6. **Everything feeds the repair loop.** Real defects end up in the Vector Lab queue, either captured automatically or reported by the person (section 6).

## 2. Agent tool calls

### 2.1 Vector tools (`src/actions.ts`)

Every tool the model can call is defined once in `actions.ts`: a zod spec, a description for native loops and a compact signature for the JSON loop. TypeScript refuses a tool that is missing one of the three.

Shape:

- A tool with one job takes named fields: `read {file}`, `memory {note}`.
- A tool with several jobs takes an `action` enum first, then flat optional fields: `browse {action, value?}`, `panel {action, kind?, panel?, name?, args?}`. Do not nest objects unless the data is a list (`delegate.jobs`).

Field names. Use these and no synonyms:

| Field                           | Meaning                                                            |
| ------------------------------- | ------------------------------------------------------------------ |
| `file`                          | A project-relative path with forward slashes. Never absolute.      |
| `folder`                        | A project-relative folder. Omitted or `"."` means the root.        |
| `text`                          | Full text content (a file body, an answer).                        |
| `note`                          | A short human-readable remark.                                     |
| `question`                      | Something the caller waits on an answer for.                       |
| `action`                        | The verb of a multi-job tool.                                      |
| `kind`, `panel`, `name`, `args` | Panel kind id, panel instance id, command name, command arguments. |

Limits. Every string has a `max()`. Ordinary strings use the shared `str` (2,000 characters); content fields say their own limit. Unbounded input is a denial-of-service bug and a token bill.

Descriptions are one or two plain sentences, imperative, written for the model: what it does, then any prerequisite ("Read an existing file first"). Do not repeat the schema in prose.

### 2.2 Results

- Return short plain text. The first line states the outcome ("Wrote src/a.ts (42 lines)."), details follow.
- A failure throws `Error` with a message that says what went wrong and what to do next: `Folder not found. List "." to see the available project folders.` Never return a failure as a success string, and never include a stack trace or a full file the model did not ask for.
- A visual result returns `{text, image}` (PNG/JPEG/WebP/GIF data URL under 4 MB). The text must still make sense to a model that cannot see images.
- Vector may append a steering note (a message the person sent while the agent worked) to a tool result. Agents read it as the person's latest instruction; tools never parse their own results back.
- Keep results small. A tool that can produce a lot (a log, a listing) truncates and says how to get more. Token cost is paid on every later step of the turn.

### 2.3 Panel commands (`PanelKind.commands`)

Command names are `snake_case` verbs. Arguments are always `z.object({...})`, and a project path argument is named `file`.

Use these canonical verbs before inventing a new one:

| Verb       | Effect       | Meaning                                                                                                                    |
| ---------- | ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `guide`    | view         | Returns the panel's how-to for agents: file format, workflow, examples. Every panel with more than three commands has one. |
| `status`   | view         | What the panel is showing and doing now, as short text.                                                                    |
| `open`     | view         | Show a project file. Takes `{file}`.                                                                                       |
| `create`   | edit         | Make a new project file from a template.                                                                                   |
| `snapshot` | view         | `{text, image}` of what the panel shows. Every visual panel has one, so agents can check their work.                       |
| `export`   | edit         | Write an output file into the project. Returns the path.                                                                   |
| `check`    | view         | Validate the current design and list problems.                                                                             |
| `set`      | view or edit | Change one setting: `{name, value}`.                                                                                       |

Known deviations, to be aliased (not renamed, so existing agent habits keep working) when each panel is next touched: slicer `load` (= `open`) and `capture` (= `snapshot`), PCB `look` (= `snapshot`) and `drc` (= `check`), printer has no `guide`.

Effects decide approvals, so pick the honest one:

- `view` changes only what is on screen. Allowed in every mode.
- `edit` writes project files or runs a process. Same rules as `write`.
- `share` sends what the panel shows (a signed-in page, a camera frame) to the model provider. Asks below Full Access.

### 2.4 Services (`src/services/<kind>.ts`)

- Op names are `camelCase` verbs (`status`, `build`, `openKicad`).
- Validate every field at the top of the op. The renderer and the paired web client are untrusted callers.
- Resolve every path with `ctx.resolve`. It rejects paths outside the project.
- Refuse desktop-only work when `ctx.remote` is true, with a message that says where to do it ("Open models from the desktop app.").
- Long work (downloads, builds) reports progress through `status`, never through a timeout. An unknown op throws `Unknown <kind> operation: <op>`.
- A service that installs a large engine implements `engine {status, install, remove}` (see `docs/MODULES.md`), and `remove` never deletes the user's own installs.

## 3. UI elements

### 3.1 Tokens

Colors, radii and type sizes come from CSS variables in `:root` (`src/style.css`). New CSS uses `var(--token)`, not hex values. This is what makes themes possible: a theme only swaps the token values.

| Token                                 | Use                                                       |
| ------------------------------------- | --------------------------------------------------------- |
| `--bg`, `--panel`, `--surface-2`      | Window background, panel surfaces, raised rows and inputs |
| `--line`, `--active`                  | Borders and dividers, hovered or selected rows            |
| `--fg`, `--muted`                     | Body text, secondary text                                 |
| `--accent`, `--blue`                  | Focus, links, primary buttons                             |
| `--danger`, `--warn`, `--ok`          | Errors, cautions, success and "on" states                 |
| `--danger-bg`, `--warn-bg`, `--ok-bg` | Tinted backgrounds behind those messages                  |
| `--radius`, `--radius-sm`             | Cards and dialogs, buttons and inputs                     |

Existing per-panel hex values are debt; replace them when you edit that file.

### 3.2 Components

Use the shared pieces in `src/ui-base.tsx` and `src/ui-kit.tsx`:

- **Buttons.** `primary` for the one main action in a view (at most one), `secondary` for the rest, `danger` for destructive actions, `IconBtn` for icon-only buttons (it sets `aria-label` and `title`). Button text is a verb: "Send report", not "OK".
- **Dialogs.** `ModalBox`. Escape and the backdrop close it, and `dirty` asks before discarding typed work.
- **Transient errors.** `notice(text)` shows a toast for 6.5 seconds. Use it for failures of an action that has no place on screen.
- **Errors tied to a control or panel.** `<ErrorNote>` (class `error-note`, `role="alert"`). It replaces the per-panel `panel-error`, `vs-error`, `cad-error` and `vt-err` classes, which remain as aliases until migrated.
- **Empty states.** `<EmptyState icon title action?>`: one sentence about what goes here and at most one action.
- **Loading.** Put `<LoaderCircle className="loader">` inside the button whose request is running and disable that button only. Do not block the whole view. A view that loads for longer than a second shows a short "Loading…" line in place.
- **Icons.** `lucide-react` only. 14 to 16 px inside controls, 18 to 19 px in headers.

### 3.3 Panels

- A panel's CSS classes start with a short prefix for its kind (`cad-`, `vs-`, `latex-`) so styles never collide.
- Layout: an optional toolbar row, the body, and an optional status line at the bottom. Toolbars use `IconBtn`s.
- `state` is small JSON: a file path and view settings, never file contents.
- Pause render loops while `visible` is false.
- A panel that needs Electron or a local process sets `desktopOnly`. The workspace shows the web client a notice.
- Each panel renders inside a `PanelBoundary`. A crash shows an error card with "Reload panel" and "Report", and the rest of the window keeps working.

### 3.4 Words

- Sentence case everywhere: "Your reports", not "Your Reports".
- Errors say what happened, then what to do: "The slicing engine is still downloading. Try again when it finishes." No "Oops", no blame, no codes without words.
- An ellipsis on a button means it opens a dialog first ("Export…").
- Talk to the person as "you". Agents' own words are not reworded.

### 3.5 Accessibility

Every control is reachable by keyboard and shows a focus ring. Icon-only controls have a label. Errors use `role="alert"`. Toggles use `role="switch"` with `aria-checked`. Expanding sections use `aria-expanded`.

## 4. Data and state

- Project data goes through `Store` (`src/store.ts`); app-wide tables (incidents, feedback) live in the same database and create themselves with `CREATE TABLE IF NOT EXISTS`.
- Renderer-only preferences (layout, open sections) go in `localStorage` under `vector.<feature>.<projectId>`.
- Every list that grows by itself is capped (incidents keep 40, feedback keeps 200).

## 5. Errors

### 5.1 Three kinds of failure

| Kind          | Examples                                                          | What happens                                                                       |
| ------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Expected      | Cancel, Stop, denied approval, signed out, permission error       | Shown to the person. Never recorded as a defect.                                   |
| Environmental | Provider offline, timeout, network down, engine still downloading | Shown with a retry path. Recorded by category, so a pattern still reaches the Lab. |
| Defect        | Exception in Vector's code, a panel crash, a bad tool reply       | Shown, recorded, and queued for investigation.                                     |

`classify()` in `src/incidents.ts` decides which is which from the message text. When you add an error message that belongs to the first row, make sure `classify()` ignores it, and add a test.

### 5.2 Where errors go

```
throw Error('what happened. what to do')
   │
   ├─ main-process op ─────► route() ──► incidents.record(area, op, error)
   ├─ agent turn ──────────► Engine.run ─► incidents.record('agent', operation, error)
   ├─ renderer exception ──► rendererFault
   └─ panel crash ─────────► PanelBoundary ─► rendererFault('panel')
                                    │
                    card on the Vector Lab board ──► board worker ──► tested fix
```

Rules:

- Never swallow an error. An empty `catch {}` needs a comment saying why the failure doesn't matter.
- An incident stores only an area, an operation name from a fixed list and a category. Never a message, path, URL or stack. New request ops must be added to `sources` in `incidents.ts`, or they are recorded as `unknown`.
- Every fix starts with a test that fails for the observed reason (`VECTOR-LAB.md`).

## 6. Feedback

The person can always say what is wrong or what they want, from anywhere in Vector, and it goes to the same repair loop as captured errors. It is not a bug tracker: the backend is Vector Lab. The design follows a feedback system Zach uses at work; only the design was borrowed, not code.

**Where.** The Feedback tab on the right edge of the window, `Ctrl+Shift+F`, and Report on a crashed panel. The tab steps aside while a dialog is open.

**The form** (`src/FeedbackUI.tsx`):

- A type: Bug, Idea, Feedback or Question. Each has its own prompt in the text box.
- Priority (Low, Normal, High, Urgent) and "This is blocking my work". Both are shown on the report's Lab board card; scrum picks cards in board order.
- **Point at it**: the person clicks the part of Vector they mean. Vector keeps its role, label, visible text, section, panel kind and a short selector. It never reads what was typed into a field.
- Images: **Capture window** (desktop), paste, or **Add image**. Up to 3, re-encoded as JPEG with the longest edge at most 1920 px and at most 4 MB each. The desktop process checks the bytes, not the label.
- "Show what's included automatically" lists everything else that is sent: Vector version, window size, desktop or paired browser, open tab, dialog and panels, the last 10 views and the last 10 window errors (home folder stripped, secrets redacted). Never chats, files or project paths.
- `Ctrl+Enter` sends, `Esc` closes. After sending, the form says where the report went and offers Track it and Send another.

**What happens** (`src/feedback.ts`, `src/lab-board.ts`, `src/maintenance.ts`):

- The report is stored in the `feedback` table (images in `feedback_images`), at most 30 per 10 minutes and the newest 200 kept.
- Each open report becomes one Backlog card titled `Feedback #<id>: <type>` on the Vector Lab board (`feedback.card` links them), and the board's scrum picks it up like other work. When a worker starts on the card, the report is linked to that chat.
- The card carries the person's message as written, because they wrote them to be sent, plus where they were. Window errors, recent views and screenshots stay in feedback storage; the card only says how many screenshots there are.
- Resolving or dismissing a report blocks its card so scrum skips it; reopening unblocks it. Deleting the card takes the report off the board until it is reopened.
- The Lab ends its report with `Status: fixed`, `answered`, `needs info` or `declined`.

**Status** follows the Lab thread: New (waiting for the Lab), Investigating, Needs you (the Lab asked a question, wants an approval or stopped), Lab replied, and the person's own Resolved or Dismissed. Questions and answers raise a popup at the bottom right and a badge on the Feedback tab. **Your reports** lists every report with its status, screenshots, the Lab's latest answer, Open investigation and a reply box that continues the Lab thread.

**Without a Lab**, reports wait in the queue. The form and Your reports offer **Set up Vector Lab…**, which creates the Lab project from a Vector source folder (the one with `VECTOR-LAB.md`), the same as `scripts/setup-lab.mjs`.

## 7. Tests

- Unit tests sit next to the code as `*.test.ts` and run with `npx tsc && node --test out/*.test.js`.
- Tests never use real accounts, live databases or the network: providers are scripted (`claudeRuntime`, `codexProcess`, fake `infer`).
- A UI change that could break layout gets a headless check (see `docs/HOW-VECTOR-WORKS.md` and the Playwright trick in the workspace notes).

## 8. Checklist for every change

- [ ] Reuses the existing tool, component, token and verb, or replaces the old one everywhere.
- [ ] New agent-facing tools or commands follow section 2: field names, `max()` limits, honest effect, actionable errors, small results.
- [ ] New CSS uses tokens and a kind prefix. No new hex values outside `:root`.
- [ ] Every new control has a label, keyboard access and focus styling.
- [ ] Failures are visible, expected outcomes are not recorded as defects, and new ops are in the incident vocabulary.
- [ ] Nothing private leaves the machine without the person choosing to send it.
- [ ] A test covers the change, and a bug fix has a regression test.
- [ ] New optional tools have a module entry (`docs/MODULES.md`), and large renderer-only packages are excluded from the installer.
- [ ] `docs/` explains anything a future contributor (or agent) would have to rediscover.
