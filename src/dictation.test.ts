import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { allowMicrophone, type MediaRequest } from './media-permission.js'
import { insertAt, micError, moduleProblem, nextDictation, type Dictation } from './dictation/state.js'
import { MAX_WAV_BYTES, checkWav, encodeWav } from './dictation/wav.js'
import {
  DEFAULT_FOLDER,
  DOWNLOADS,
  checkFolder,
  chooseFolder,
  cleanTranscript,
  install,
  isInstalled,
  remove,
  transcribe,
} from './dictation/whisper.js'
import { MODULES, moduleForService } from './modules/catalog.js'
import { serviceFor } from './services.js'
import './services/dictation.js'

const page = 'vector://app/index.html'
const mic: MediaRequest = { mainWindow: true, mainFrame: true, url: page, permission: 'media', mediaTypes: ['audio'] }

test('only the main window app page gets the microphone', () => {
  assert.equal(allowMicrophone(mic, page), true)
  const denied: Partial<MediaRequest>[] = [
    { mediaTypes: ['video'] },
    { mediaTypes: ['audio', 'video'] },
    { mediaTypes: [] },
    { mediaTypes: undefined },
    { url: 'vector://app/popout.html' },
    { url: 'https://example.com/' },
    { url: 'vector://app/index.html#x' },
    { url: undefined },
    { mainWindow: false }, // a popout or a browser panel's webContents
    { mainFrame: false },
    { permission: 'display-capture' },
    { permission: 'geolocation' },
    { permission: 'notifications' },
    { permission: 'clipboard-read' },
  ]
  for (const change of denied) assert.equal(allowMicrophone({ ...mic, ...change }, page), false, JSON.stringify(change))
})

test('the mic button records on one click and transcribes on the next', () => {
  let s: Dictation = { phase: 'idle' }
  s = nextDictation(s, { type: 'press' })
  assert.equal(s.phase, 'starting')
  assert.equal(nextDictation(s, { type: 'press' }).phase, 'starting', 'clicks while the mic opens are ignored')
  s = nextDictation(s, { type: 'started' })
  assert.equal(s.phase, 'recording')
  s = nextDictation(s, { type: 'press' })
  assert.equal(s.phase, 'transcribing')
  assert.equal(nextDictation(s, { type: 'press' }).phase, 'transcribing')
  assert.equal(nextDictation(s, { type: 'done' }).phase, 'idle')
  const failed = nextDictation(s, { type: 'fail', message: 'Transcription failed.' })
  assert.deepEqual(failed, { phase: 'error', message: 'Transcription failed.' })
  assert.equal(nextDictation(failed, { type: 'press' }).phase, 'starting', 'a click after an error starts over')
  assert.equal(nextDictation({ phase: 'idle' }, { type: 'done' }).phase, 'idle')
})

test('a transcript goes in at the cursor without running into words', () => {
  assert.deepEqual(insertAt('', 0, 0, ' hello world '), { text: 'hello world', caret: 11 })
  assert.deepEqual(insertAt('Please fix', 10, 10, 'the build.'), { text: 'Please fix the build.', caret: 21 })
  assert.deepEqual(insertAt('Fix bug', 0, 0, 'Please'), { text: 'Please Fix bug', caret: 7 })
  assert.deepEqual(insertAt('a  b', 2, 2, 'x'), { text: 'a x b', caret: 3 })
  assert.deepEqual(insertAt('one two three', 4, 7, '2'), { text: 'one 2 three', caret: 5 })
  assert.deepEqual(insertAt('Hi.', 2, 2, 'there'), { text: 'Hi there.', caret: 8 })
  assert.deepEqual(insertAt('keep', 2, 2, '  '), { text: 'keep', caret: 2 })
  assert.equal(insertAt('ab', 99, 99, 'c').text, 'ab c')
})

test('failures are named in plain words', () => {
  assert.match(micError({ name: 'NotFoundError' }), /^No microphone was found/)
  assert.match(micError({ name: 'NotAllowedError' }), /not allowed to use the microphone/)
  assert.match(micError({ name: 'SecurityError' }), /not allowed to use the microphone/)
  assert.match(micError({ name: 'NotReadableError' }), /Another app may be using it/)
  assert.match(micError(new Error('x')), /could not be started/)
  assert.match(micError(undefined), /could not be started/)
  assert.match(moduleProblem(undefined)!, /turned off.*Settings > Modules/)
  assert.match(moduleProblem({ enabled: false })!, /turned off/)
  assert.match(moduleProblem({ enabled: true, engine: { installed: false, busy: false } })!, /not installed.*Settings > Modules/)
  assert.match(moduleProblem({ enabled: true })!, /not installed/)
  assert.match(moduleProblem({ enabled: true, engine: { installed: false, busy: true } })!, /still downloading/)
  const drive = 'Drive D: is not available. Voice dictation keeps its speech engine in D:\\Vector. Connect the drive, then try again.'
  assert.equal(moduleProblem({ enabled: true, engine: { installed: false, busy: false, error: drive } }), drive)
  assert.match(
    moduleProblem({ enabled: true, engine: { installed: false, busy: false, error: 'HTTP 500 somewhere' } })!,
    /not installed/,
  )
  assert.equal(moduleProblem({ enabled: true, engine: { installed: true, busy: false } }), undefined)
})

test('the engine folder is on D: unless set, and never relative', () => {
  assert.equal(DEFAULT_FOLDER, 'D:\\Vector\\Modules\\whisper')
  assert.equal(chooseFolder(undefined), DEFAULT_FOLDER)
  assert.equal(chooseFolder({}), DEFAULT_FOLDER)
  assert.equal(chooseFolder({ folder: 'E:\\Speech\\..\\Speech2' }), 'E:\\Speech2')
  for (const folder of ['whisper', '\\Vector', 'C:relative', 42, '']) assert.throws(() => chooseFolder({ folder }), /full path/)
})

test('a missing drive or an unwritable folder is an error, not a fallback', async (t) => {
  const letter = 'QRSTUVWXYZ'.split('').find((l) => !fs.existsSync(l + ':\\'))
  assert.ok(letter, 'needs one unused drive letter')
  await assert.rejects(checkFolder(letter + ':\\Vector\\Modules\\whisper'), (e: Error) => {
    assert.match(e.message, new RegExp(`^Drive ${letter}: is not available\\.`))
    assert.doesNotMatch(e.message, /C:/)
    return true
  })
  const dir = mkdtempSync(join(tmpdir(), 'vector-dictation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'file'), '')
  await checkFolder(join(dir, 'ok'), true)
  assert.ok(existsSync(join(dir, 'ok')))
  assert.deepEqual(readdirSync(join(dir, 'ok')), [], 'the write test leaves nothing behind')
  await assert.rejects(checkFolder(join(dir, 'file', 'sub'), true), /^Error: Vector can't write to /)
})

test('the module entry and its downloads are pinned to official sources', () => {
  const m = MODULES.find((x) => x.id === 'dictation')!
  assert.equal(m.engine?.service, 'dictation')
  assert.deepEqual(m.panels, [])
  assert.equal(moduleForService('dictation')?.id, 'dictation')
  assert.ok(serviceFor('dictation')?.engine, 'install and remove hooks are registered')
  assert.equal(DOWNLOADS.engine.url, 'https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip')
  assert.equal(DOWNLOADS.engine.sha256, '6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb')
  assert.equal(
    DOWNLOADS.model.url,
    'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.en.bin',
  )
  assert.equal(DOWNLOADS.model.sha256, 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002')
  for (const d of Object.values(DOWNLOADS)) {
    assert.match(d.sha256, /^[0-9a-f]{64}$/)
    assert.ok(d.bytes > 0)
  }
})

test('a download that fails its checksum is not kept', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vector-dictation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fake = (async () => new Response(new Uint8Array([1, 2, 3]))) as typeof fetch
  await assert.rejects(install(dir, () => {}, { fetch: fake }), /failed its checksum/)
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(await isInstalled(dir), false)
})

// Single uncompressed entry (as in importer.test.ts), so no zip package is needed.
function archive(name: string, contents: string) {
  const filename = Buffer.from(name),
    bytes = Buffer.from(contents)
  const local = Buffer.alloc(30),
    central = Buffer.alloc(46),
    end = Buffer.alloc(22)
  local.writeUInt32LE(0x04034b50)
  central.writeUInt32LE(0x02014b50)
  end.writeUInt32LE(0x06054b50)
  for (const [b, offset] of [
    [local, 14],
    [central, 16],
  ] as const) {
    b.writeUInt32LE(crc32(bytes), offset)
    b.writeUInt32LE(bytes.length, offset + 4)
    b.writeUInt32LE(bytes.length, offset + 8)
    b.writeUInt16LE(filename.length, offset + 12)
  }
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + filename.length, 12)
  end.writeUInt32LE(local.length + filename.length + bytes.length, 16)
  return Buffer.concat([local, filename, bytes, central, filename, end])
}

test('install unpacks the engine zip (Release\\whisper-cli.exe) and the model, then removes them', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vector-dictation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const folder = join(dir, 'whisper')
  const zip = archive('Release/whisper-cli.exe', 'synthetic exe')
  const model = Buffer.from('synthetic model')
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
  const downloads = {
    engine: { url: 'https://example.invalid/engine.zip', sha256: sha(zip), bytes: zip.length },
    model: { url: 'https://example.invalid/model.bin', sha256: sha(model), bytes: model.length },
  }
  const fake = (async (url: string) => new Response(url.endsWith('.zip') ? zip : model)) as unknown as typeof fetch
  const phases = new Set<string>()
  await install(folder, (p) => phases.add(p.phase), { fetch: fake, downloads })
  assert.deepEqual([...phases].sort(), ['engine', 'model', 'unpack'])
  assert.ok(existsSync(join(folder, 'engine', 'Release', 'whisper-cli.exe')))
  assert.equal(fs.readFileSync(join(folder, 'model', 'ggml-base.en.bin'), 'utf8'), 'synthetic model')
  assert.deepEqual(readdirSync(folder).sort(), ['engine', 'installed.json', 'model'])
  await remove(folder)
  assert.equal(existsSync(folder), false)
})

test('wav files round-trip and anything else is refused', () => {
  const wav = encodeWav(new Float32Array([0, 0.5, -1, 2]))
  assert.equal(wav.length, 44 + 8)
  checkWav(wav)
  assert.equal(new DataView(wav.buffer).getInt16(48, true), -32768)
  assert.equal(new DataView(wav.buffer).getInt16(50, true), 32767, 'clipped')
  assert.throws(() => checkWav(encodeWav(new Float32Array(4), 44100)), /expected audio format/)
  assert.throws(() => checkWav(wav.subarray(0, 50)), /expected audio format/)
  assert.throws(() => checkWav(new Uint8Array(MAX_WAV_BYTES + 2)), /expected audio format/)
})

function installedFolder() {
  const dir = mkdtempSync(join(tmpdir(), 'vector-dictation-'))
  mkdirSync(join(dir, 'engine', 'Release'), { recursive: true })
  mkdirSync(join(dir, 'model'))
  writeFileSync(join(dir, 'engine', 'Release', 'whisper-cli.exe'), '')
  writeFileSync(join(dir, 'model', 'ggml-base.en.bin'), '')
  writeFileSync(
    join(dir, 'installed.json'),
    JSON.stringify({ engine: DOWNLOADS.engine.sha256, model: DOWNLOADS.model.sha256 }),
  )
  return dir
}

test('transcription runs whisper on a temporary file and deletes it', async (t) => {
  const dir = installedFolder()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(await isInstalled(dir), true)
  const wav = encodeWav(new Float32Array(1600))
  let seen: string[] = []
  const text = await transcribe(dir, wav, async (exe, args, cwd) => {
    seen = args
    assert.equal(exe, join(dir, 'engine', 'Release', 'whisper-cli.exe'))
    assert.equal(cwd, join(dir, 'engine', 'Release'))
    const audio = args[args.indexOf('-f') + 1]
    assert.ok(audio.startsWith(join(dir, 'tmp')), 'temporary audio stays in the module folder')
    assert.deepEqual(new Uint8Array(fs.readFileSync(audio)), wav)
    return '[BLANK_AUDIO]\n Hello there.\n How are you?\n'
  })
  assert.equal(text, 'Hello there. How are you?')
  assert.equal(seen[seen.indexOf('-m') + 1], join(dir, 'model', 'ggml-base.en.bin'))
  assert.deepEqual(readdirSync(join(dir, 'tmp')), [])

  await assert.rejects(
    transcribe(dir, wav, async () => {
      throw Error('whisper said something private')
    }),
    (e: Error) => /^Transcription failed\./.test(e.message) && !/private/.test(e.message),
  )
  assert.deepEqual(readdirSync(join(dir, 'tmp')), [], 'deleted after a failure too')
  await assert.rejects(transcribe(dir, new Uint8Array(10), async () => ''), /expected audio format/)
})

test('transcription without the engine points to Settings > Modules', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vector-dictation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await assert.rejects(transcribe(dir, encodeWav(new Float32Array(16))), /not installed\. Download it in Settings > Modules/)
})

test('transcripts drop whisper markers', () => {
  assert.equal(cleanTranscript(' [BLANK_AUDIO] '), '')
  assert.equal(cleanTranscript('(music) Hi.\n[ Silence ]\nBye.'), 'Hi. Bye.')
})

test('the dictation service refuses the paired web client', async () => {
  const handle = serviceFor('dictation')!.handle
  const ctx = { project: {} as any, remote: true, resolve: (r: string) => r }
  await assert.rejects(async () => handle('transcribe', { audio: 'AAAA' }, ctx), /desktop app/)
  await assert.rejects(async () => handle('nope', {}, { ...ctx, remote: false }), /Unknown dictation operation/)
  await assert.rejects(async () => handle('transcribe', { audio: 7 }, { ...ctx, remote: false }), /missing or too long/)
})
