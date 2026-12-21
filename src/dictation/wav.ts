// The audio format whisper.cpp reads: a WAV file of 16 kHz, mono, 16-bit PCM.
// The window encodes the recording with encodeWav; the main process checks
// what it receives with checkWav before writing it to disk.
//
// Shared by the main process and the window: no React, Electron or Node.

export const SAMPLE_RATE = 16000
// Five minutes. The window stops recording here; the main process refuses more.
export const MAX_SECONDS = 300
export const MAX_WAV_BYTES = 44 + MAX_SECONDS * SAMPLE_RATE * 2

// Mono samples in -1..1 → a 16-bit PCM WAV file.
export function encodeWav(samples: Float32Array, rate = SAMPLE_RATE): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2)
  const v = new DataView(out.buffer)
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, 1, true) // mono
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  text(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  samples.forEach((s, i) => {
    const c = Math.max(-1, Math.min(1, s))
    v.setInt16(44 + i * 2, c < 0 ? c * 0x8000 : c * 0x7fff, true)
  })
  return out
}

// Throws unless bytes is a WAV that encodeWav could have made.
export function checkWav(bytes: Uint8Array) {
  const bad = () => Error('The recording is not in the expected audio format. Record again.')
  if (bytes.length < 44 || bytes.length > MAX_WAV_BYTES) throw bad()
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
  if (
    text(0) !== 'RIFF' ||
    text(8) !== 'WAVE' ||
    text(12) !== 'fmt ' ||
    v.getUint16(20, true) !== 1 ||
    v.getUint16(22, true) !== 1 ||
    v.getUint32(24, true) !== SAMPLE_RATE ||
    v.getUint16(34, true) !== 16 ||
    text(36) !== 'data' ||
    v.getUint32(40, true) !== bytes.length - 44
  )
    throw bad()
}
