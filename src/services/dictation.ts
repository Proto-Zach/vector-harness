// Voice dictation (the mic button in the composer). The window records,
// converts the recording to a 16 kHz WAV and sends it here as base64:
//
//   transcribe {audio}   → {text}
//
// The engine lives outside %APPDATA%, on drive D: (see src/dictation/whisper.ts),
// and is installed and removed from Settings > Modules through engine hooks.

import fs from 'node:fs/promises'
import path from 'node:path'
import { appPaths } from '../app-paths.js'
import { registerService, type EngineHooks, type ServiceContext } from '../services.js'
import {
  WHISPER_VERSION,
  checkFolder,
  chooseFolder,
  install,
  isInstalled,
  remove,
  transcribe,
  type Progress,
} from '../dictation/whisper.js'
import { MAX_WAV_BYTES } from '../dictation/wav.js'

async function folder() {
  const file = path.join(appPaths.data || path.join(process.cwd(), '.test-out'), 'dictation.json')
  const raw = await fs.readFile(file, 'utf8').catch(() => '')
  let saved: unknown
  try {
    saved = raw ? JSON.parse(raw) : undefined
  } catch {
    throw Error('dictation.json is not valid JSON. Fix or delete it, then try again.')
  }
  return chooseFolder(saved)
}

let pending: { progress?: Progress; error?: string; done: Promise<unknown> } | undefined
let working = false

async function handle(op: string, data: Record<string, unknown>, ctx: ServiceContext) {
  if (ctx.remote) throw Error('Dictate from the Vector desktop app.')
  if (op !== 'transcribe') throw Error('Unknown dictation operation: ' + op)
  const audio = data.audio
  if (typeof audio !== 'string' || !audio || audio.length > Math.ceil(MAX_WAV_BYTES / 3) * 4 + 4)
    throw Error('The recording is missing or too long. Recordings can be up to five minutes.')
  if (working) throw Error('Vector is still transcribing your last recording. Try again when it finishes.')
  working = true
  try {
    return { text: await transcribe(await folder(), Buffer.from(audio, 'base64')) }
  } finally {
    working = false
  }
}

const phase = { engine: 'Downloading the speech engine', unpack: 'Unpacking', model: 'Downloading the base.en model' }

const engineHooks: EngineHooks = {
  async status() {
    const where = await folder()
    const busy = !!pending && !pending.error
    const p = pending?.progress
    if (busy)
      return {
        installed: false,
        busy,
        ...(p ? { progress: p.total ? p.received / p.total : undefined, detail: phase[p.phase] } : {}),
      }
    try {
      await checkFolder(where)
    } catch (e) {
      return { installed: false, busy: false, error: (e as Error).message }
    }
    const installed = await isInstalled(where)
    return {
      installed,
      busy: false,
      ...(installed ? { detail: `whisper.cpp ${WHISPER_VERSION} · base.en · ${where}` } : { detail: 'Saves to ' + where }),
      ...(pending?.error && !installed ? { error: pending.error } : {}),
    }
  },
  async install() {
    const where = await folder()
    if (pending && !pending.error) return pending.done
    const state: NonNullable<typeof pending> = { done: Promise.resolve() }
    state.done = install(where, (p) => (state.progress = p)).then(
      () => {
        if (pending === state) pending = undefined
      },
      (e) => {
        state.error = e instanceof Error ? e.message : String(e)
        throw e
      },
    )
    pending = state
    return state.done
  },
  async remove() {
    if (pending && !pending.error) throw Error('Voice dictation is still downloading. Try again when it finishes.')
    if (working) throw Error('Vector is still transcribing. Try again when it finishes.')
    pending = undefined
    await remove(await folder())
  },
}

registerService('dictation', { handle, engine: engineHooks })
