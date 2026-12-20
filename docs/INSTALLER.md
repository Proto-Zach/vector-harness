# Windows installer

Vector is packaged with [electron-builder](https://www.electron.build) into an
NSIS installer, `Vector-Setup-<version>.exe`.

## Getting a build

- **GitHub Releases (normal way):** every push to `master` (every merged PR)
  publishes a release automatically through `.github/workflows/release.yml`.
  The version is `package.json`'s version, or one patch above the newest `v*`
  tag when that version is already out (0.1.0, 0.1.1, 0.1.2...). To start a
  new minor or major line, set the version in `package.json` (say 0.2.0) in a
  PR. Pushing a tag such as `v1.0.0` by hand releases exactly that version.
- **Pull requests** only build the installer and attach it to the run as an
  artifact (Actions > the run > Artifacts), for testing before merge.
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

## Updates

The installed app checks GitHub Releases 15 seconds after it starts and every
4 hours (`src/updater.ts`, electron-updater). A newer version downloads in the
background; Vector then offers **Restart now** or installs it the next time it
quits. Settings > Modules shows the version, the update status and a **Check
for updates** button. Each release carries `latest.yml` and the installer's
`.blockmap`, which the updater reads; don't delete them from a release.
Development checkouts and isolated test windows never check.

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
- The installer is about 400 MB (the first CI build of 0.1.0 was 410 MB),
  mostly Electron and the Claude Code CLI binary. Making the Claude CLI a
  download too would roughly halve it.
