import type { Project, Thread } from './shared.js'
import type { Incident } from './incidents.js'
import { thread } from './store.js'

export function nextIncident(p: Project, items: Incident[], now = Date.now()) {
  if (!p.lab || !p.watch) return
  const handled = new Set<number>()
  for (const t of p.threads) {
    if (
      t.state === 'Working' ||
      t.state === 'Waiting on you' ||
      (t.incident !== undefined && t.state === 'Paused' && items.some((item) => item.id === t.incident))
    )
      return
    if (t.incident !== undefined) {
      handled.add(t.incident)
      if ((t.messages[0]?.at || 0) > now - 300000) return
    }
  }
  return items.find((item) => !handled.has(item.id))
}

export function investigate(p: Project, item: Incident, start: (t: Thread, text: string) => void) {
  if (!p.lab) throw Error('Open Vector Lab first.')
  if (
    p.threads.some((t) => t.incident !== undefined && (t.state === 'Working' || t.state === 'Waiting on you'))
  )
    throw Error('Finish the current investigation first.')
  const task = thread(item.source + ' · ' + item.kind, p.threads[0].model)
  task.incident = item.id
  const prompt = [
    'Investigate issue #' + item.id + ' in Vector. Follow the maintenance instructions.',
    'Area ' +
      item.area +
      '. Operation ' +
      item.source +
      '. Symptom ' +
      item.kind +
      '. Occurrences ' +
      item.count +
      '.',
    'Only a sanitized category is available. Verify it with a test before changing code.',
  ].join('\n')
  p.threads.push(task)
  try {
    start(task, prompt)
  } catch (err) {
    p.threads.pop()
    throw err
  }
}
