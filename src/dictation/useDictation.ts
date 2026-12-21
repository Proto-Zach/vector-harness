// The composer's mic button (desktop window only). Records with MediaRecorder,
// converts the recording to a 16 kHz mono WAV in the window (Chromium's
// decoder and resampler, no extra package) and sends it to the dictation
// service, which runs whisper.cpp locally. The transcript is handed to
// onText to insert at the cursor; it is never sent or kept anywhere else.

import { useEffect, useRef, useState } from 'react'
import { call, errorText } from '../ui-base.js'
import { useModules } from '../modules/client.js'
import { MAX_SECONDS, SAMPLE_RATE, encodeWav } from './wav.js'
import { micError, moduleProblem, nextDictation, type Dictation, type DictationEvent } from './state.js'

type Recording = { recorder: MediaRecorder; stream: MediaStream; chunks: Blob[]; timer: number }

function base64(bytes: Uint8Array) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

async function toWav(blob: Blob) {
  const context = new AudioContext()
  let decoded: AudioBuffer
  try {
    decoded = await context.decodeAudioData(await blob.arrayBuffer())
  } finally {
    void context.close()
  }
  const length = Math.max(1, Math.ceil(decoded.duration * SAMPLE_RATE))
  const offline = new OfflineAudioContext(1, length, SAMPLE_RATE)
  const source = offline.createBufferSource()
  source.buffer = decoded
  source.connect(offline.destination)
  source.start()
  return encodeWav((await offline.startRendering()).getChannelData(0))
}

export function useDictation(project: string, onText: (text: string) => void) {
  const [state, setState] = useState<Dictation>({ phase: 'idle' })
  const current = useRef(state)
  const rec = useRef<Recording | undefined>(undefined)
  const text = useRef(onText)
  text.current = onText
  const view = useModules()
  const send = (e: DictationEvent) => {
    current.current = nextDictation(current.current, e)
    setState(current.current)
  }
  const release = () => {
    const r = rec.current
    rec.current = undefined
    if (!r) return
    clearTimeout(r.timer)
    r.stream.getTracks().forEach((t) => t.stop())
    return r
  }
  // Leaving the thread drops a recording in progress.
  useEffect(
    () => () => {
      const r = release()
      if (r && r.recorder.state !== 'inactive') {
        r.recorder.onstop = null
        r.recorder.stop()
      }
    },
    [],
  )

  const start = async () => {
    const problem = moduleProblem(view?.modules.find((m) => m.id === 'dictation'))
    if (problem) return send({ type: 'fail', message: problem })
    let stream: MediaStream
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(Error(), { name: 'NotFoundError' })
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
    } catch (e) {
      return send({ type: 'fail', message: micError(e) })
    }
    if (current.current.phase !== 'starting') return stream.getTracks().forEach((t) => t.stop())
    try {
      const recorder = new MediaRecorder(stream)
      const r: Recording = { recorder, stream, chunks: [], timer: 0 }
      recorder.ondataavailable = (e) => e.data.size && r.chunks.push(e.data)
      recorder.onstop = () => void finish(r)
      recorder.start()
      r.timer = window.setTimeout(() => stop(), MAX_SECONDS * 1000)
      rec.current = r
      send({ type: 'started' })
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop())
      send({ type: 'fail', message: micError(e) })
    }
  }
  const stop = () => {
    if (current.current.phase !== 'recording') return
    send({ type: 'press' })
    rec.current?.recorder.stop()
  }
  const finish = async (r: Recording) => {
    release()
    let wav: Uint8Array
    try {
      wav = await toWav(new Blob(r.chunks, { type: r.recorder.mimeType }))
    } catch (e) {
      return send({ type: 'fail', message: micError(e && (e as Error).name ? e : { name: 'EncodingError' }) })
    }
    try {
      const { text: words } = await call('service', {
        project,
        kind: 'dictation',
        op: 'transcribe',
        data: { audio: base64(wav) },
      })
      if (!String(words || '').trim())
        return send({ type: 'fail', message: 'No speech was heard. Try again, closer to the microphone.' })
      text.current(String(words))
      send({ type: 'done' })
    } catch (e) {
      send({ type: 'fail', message: errorText(e) })
    }
  }
  const press = () => {
    const phase = current.current.phase
    if (phase === 'recording') return stop()
    if (phase !== 'idle' && phase !== 'error') return
    send({ type: 'press' })
    void start()
  }
  return { state, press }
}
