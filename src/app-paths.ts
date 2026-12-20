// Where Vector's files are, in a development checkout and in the installed app.
//
// The installer (electron-builder, see docs/INSTALLER.md) packs the app into
// resources/app.asar. Electron reads files inside the archive, but Windows
// cannot run a program from it or open it with another app, so executables
// and documents opened by the shell are unpacked next to it into
// resources/app.asar.unpacked (package.json build.asarUnpack). This module has
// no Electron import, so services and tests can use it under plain Node.

import path from 'node:path'

// True inside the installed app.
export const packaged = /[\\/]app\.asar[\\/]/.test(import.meta.url.replace(/%5C/gi, '/'))

// The real location of a file that build.asarUnpack keeps outside the archive.
export function unpacked(file: string) {
  return file.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2')
}

// Folders that main.ts fills in at startup.
export const appPaths = {
  // %APPDATA%\Vector (Electron's userData).
  data: '',
  // resources\ next to Vector.exe; build.extraResources land here.
  resources: '',
  // Vector.exe, or electron.exe in a checkout. Runs Node scripts with
  // ELECTRON_RUN_AS_NODE=1, so engines need no separate Node.js install.
  exe: process.execPath,
}

// Downloaded engines, one folder each, in the user's data folder. Tests that
// never set appPaths.data get .test-out in the working folder instead.
export function engineHome(name: string) {
  return path.join(appPaths.data || path.join(process.cwd(), '.test-out'), 'engines', name)
}
