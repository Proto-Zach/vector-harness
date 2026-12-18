import type { Message, Project, Thread } from './shared.js'

// Classify the whole turn before showing tool-shaped output. A provider can
// split tokens anywhere, including within a Markdown fence or tool name.
export function streamProse(emit: (text: string) => void) {
  let held = false
  return (delta: string) => {
    if (held) return
    const start = delta.search(/[{`]/)
    if (start === -1) return emit(delta)
    if (start) emit(delta.slice(0, start))
    held = true
  }
}

export function needsReply(text: string) {
  const clean = text
    .trim()
    .replace(/[*_~]+$/, '')
    .trim()
  return /^(?:[*_]*)(?:question for you|clarification needed)\s*[:：]/im.test(clean) || /[?？]$/.test(clean)
}

function displayThread(thread: Thread, lead: boolean) {
  const messages: Message[] = []
  let inDelegate = false
  for (const m of thread.messages) {
    if (m.role === 'tool' && m.text === 'delegate') {
      inDelegate = true
      continue
    }
    if (m.role === 'handoff') {
      // The original task is private inference context. The thread retains a
      // backlink, but its assignment is not a chat message or a search snippet.
      if (!lead) messages.push({ ...m, text: 'From coordinator' })
      continue
    }
    if (inDelegate && m.role === 'tool') {
      inDelegate = false
      continue
    }
    if (m.role === 'user' || m.role === 'agent') inDelegate = false
    messages.push(m)
  }
  return { ...thread, messages }
}

// Build one live link per child, including for old projects. A later reply
// moves its card forward without feeding notifications into model history.
export function visibleProject(p: Project) {
  const threads = p.threads.map((t, i) => displayThread(t, i === 0))
  const main = threads[0]
  if (!main) return p
  const assigned = new Map(
    p.threads[0].messages.filter((m) => m.role === 'handoff').map((m) => [m.thread, m]),
  )
  for (const t of threads.slice(1)) {
    if(t.imported && !t.imported.continued)continue
    const original = assigned.get(t.id)
    const last = t.messages.at(-1)
    if (!last && !original) continue
    main.messages.push({
      id: original?.id || 'thread-' + t.id,
      role: 'handoff',
      text: t.title,
      thread: t.id,
      model: t.model,
      at: last?.at ?? original!.at,
    })
  }
  main.messages.sort((a, b) => a.at - b.at)
  return { ...p, threads }
}
