// Runs npm for engines that are npm packages (the PCB engine), without
// needing Node.js or npm on the user's PC.
//
// Vector bundles npm (the `npm` dependency) and runs it with Vector's own
// Node: Vector.exe with ELECTRON_RUN_AS_NODE=1. Install scripts of the engine's
// packages call `node`, so a small node shim that does the same goes first on
// PATH. In a development checkout this works the same way with electron.exe,
// or with plain node under the test runner.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { appPaths, engineHome, unpacked } from '../app-paths.js'

const require = createRequire(import.meta.url)

function npmCli(): string | undefined {
  try {
    return unpacked(require.resolve('npm/bin/npm-cli.js'))
  } catch {
    return undefined
  }
}

// A folder holding a `node` that runs Vector's Node.
function nodeShim() {
  const dir = path.join(engineHome('bin'))
  fs.mkdirSync(dir, { recursive: true })
  if (process.platform === 'win32')
    fs.writeFileSync(
      path.join(dir, 'node.cmd'),
      `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${appPaths.exe}" %*\r\n`,
    )
  else {
    const file = path.join(dir, 'node')
    fs.writeFileSync(file, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${appPaths.exe}" "$@"\n`)
    fs.chmodSync(file, 0o755)
  }
  return dir
}

// Runs `npm <args>` in dir. Resolves with the tail of the log; rejects with it.
export function npm(
  dir: string,
  args: string[],
  onLine: (line: string) => void = () => {},
  limit = 30 * 60_000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const cli = npmCli()
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      npm_config_update_notifier: 'false',
    }
    const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
    env[pathKey] = nodeShim() + path.delimiter + (env[pathKey] ?? '')
    const child = cli
      ? spawn(appPaths.exe, [cli, ...args], {
          cwd: dir,
          env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : // No bundled npm (an unusual checkout): use the one on PATH.
        spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
          cwd: dir,
          env,
          windowsHide: true,
          shell: process.platform === 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
    let log = ''
    let partial = ''
    const take = (d: Buffer) => {
      log = (log + d).slice(-4000)
      const lines = (partial + d).split('\n')
      partial = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) onLine(line.trim().slice(0, 300))
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    const timer = setTimeout(() => child.kill(), limit)
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      code === 0 ? resolve(log.trim()) : reject(Error(log.trim() || 'npm stopped with code ' + code))
    })
  })
}
