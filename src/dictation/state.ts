// The mic button's logic, kept free of React and the DOM so it can be tested:
// the recording state machine, where the transcript goes in the draft, and
// what each failure is called in words.

export type Dictation =
  | { phase: 'idle' }
  | { phase: 'starting' } // asking for the microphone
  | { phase: 'recording' }
  | { phase: 'transcribing' }
  | { phase: 'error'; message: string }

export type DictationEvent =
  | { type: 'press' } // the mic button
  | { type: 'started' } // the microphone is open
  | { type: 'done' } // the transcript was inserted (or there was none)
  | { type: 'fail'; message: string }

// Click to start, click again to stop. Clicks while the microphone opens or
// while transcribing are ignored; a click after an error starts over.
export function nextDictation(s: Dictation, e: DictationEvent): Dictation {
  if (e.type === 'fail') return { phase: 'error', message: e.message }
  switch (s.phase) {
    case 'idle':
    case 'error':
      return e.type === 'press' ? { phase: 'starting' } : s
    case 'starting':
      return e.type === 'started' ? { phase: 'recording' } : s
    case 'recording':
      return e.type === 'press' ? { phase: 'transcribing' } : s
    case 'transcribing':
      return e.type === 'done' ? { phase: 'idle' } : s
  }
}

// Puts words into text in place of the selection start..end, with a space on
// either side where they would otherwise run into a neighbouring word.
export function insertAt(text: string, start: number, end: number, words: string) {
  const a = Math.max(0, Math.min(start, text.length))
  const b = Math.max(a, Math.min(end, text.length))
  words = words.trim()
  if (!words) return { text, caret: b }
  const before = text.slice(0, a)
  const after = text.slice(b)
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const trail = after && !/^[\s.,;:!?)\]}]/.test(after) ? ' ' : ''
  const piece = lead + words + trail
  return { text: before + piece + after, caret: a + piece.length }
}

// getUserMedia and MediaRecorder failures → what to tell the person.
export function micError(e: unknown) {
  const name = e && typeof e === 'object' && 'name' in e ? String((e as { name: unknown }).name) : ''
  switch (name) {
    case 'NotFoundError':
    case 'OverconstrainedError':
    case 'DevicesNotFoundError':
      return 'No microphone was found. Connect one, or check that Windows can see it, then try again.'
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'Vector is not allowed to use the microphone. In Windows Settings > Privacy & security > Microphone, allow desktop apps to use it, then try again.'
    case 'NotReadableError':
    case 'AbortError':
      return 'The microphone could not be started. Another app may be using it. Close that app, then try again.'
    case 'EncodingError':
      return 'The recording could not be read. Try again.'
  }
  return 'The recording could not be started. Try again.'
}

// What the window says when dictation can't run yet, from the module state.
export function moduleProblem(m: { enabled: boolean; engine?: { installed: boolean; busy: boolean; error?: string } } | undefined) {
  if (!m || !m.enabled) return 'Voice dictation is turned off. Turn it on in Settings > Modules.'
  if (m.engine?.busy) return 'Voice dictation is still downloading. Try again when it finishes in Settings > Modules.'
  if (m.engine?.installed) return undefined
  if (m.engine?.error && /^Drive |can't write to/.test(m.engine.error)) return m.engine.error
  return 'Voice dictation is not installed. Download it in Settings > Modules, then try again.'
}
