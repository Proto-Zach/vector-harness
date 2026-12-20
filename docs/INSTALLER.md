# Windows installer

Vector is packaged with [electron-builder](https://www.electron.build) into an
NSIS installer, `Vector-Setup-<version>.exe`.

## Getting a build

- **GitHub:** the *Windows installer* workflow (`.github/workflows/release.yml`)
  builds the installer on every push to `master` and every pull request, and
  uploads it as an artifact. Pushing a tag such as `v0.2.0` also creates a
  GitHub release with the installer attached and the version set from the tag.
- **Locally on Windows:** `npm ci` then `npm run dist`. The installer lands in
  `release/`. `npm run dist:dir` builds the unpacked app only
  (`release/win-unpacked/Vector.exe`), which is quicker for testing.

## What the installer does

- Installs per user (no admin prompt) into `%LOCALAPPDATA%\Programs\Vector`,
  with an option to choose another folder.
- Adds Start menu and desktop shortcuts and starts Vector when it finishes.
- Uninstall (Settings > Apps) removes the program but keeps
  `%APPDATA%\Vector`: projects, chats, settings and downloaded module engines.
- User data is the same folder a development checkout uses, so switching from
  `Vector.cmd` to the installed app keeps everything.

## How the app is laid out

- `resources/app.asar` holds `out/`, `dist/`, `GUIDE.html` and the main
  process's npm packages. Renderer-only packages are left out (see
  `build.files`), because Vite bundles them into `dist/`.
- `resources/app.asar.unpacked` holds what Windows must run or open directly:
  `out/Desktop.exe`, the Claude Code CLI (`claude.exe`), npm, `GUIDE.html`.
  `src/app-paths.ts` (`unpacked()`) maps paths to it.
- `resources/engines/pcb` holds the PCB engine's `package.json`, lock and
  worker; the PCB module copies them to `%APPDATA%\Vector\engines\pcb` and runs
  `npm ci` there.

## Not done yet

- **Code signing.** The installer is unsigned, so SmartScreen shows "Windows
  protected your PC" on first run (More info > Run anyway). Signing needs a
  code-signing certificate; electron-builder picks it up from `CSC_LINK` and
  `CSC_KEY_PASSWORD` secrets.
- **Auto-update.** electron-builder writes the metadata for `electron-updater`;
  wiring it to GitHub releases is a small follow-up.
- The installer is about 400 MB (the first CI build of 0.1.0 was 410 MB),
  mostly Electron and the Claude Code CLI binary. Making the Claude CLI a
  download too would roughly halve it.
