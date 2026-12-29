import type { Concept, Idea, Question } from './types.js'

// What stays after a lesson: each landed idea becomes a concept. Pure
// functions; service.ts stores the rows.

// streak counts the successes that earned the current interval. It stays in the
// main process.
export type StoredConcept = Concept & { streak: number }
export type Outcome = NonNullable<Question['verdict']>

export const day = 24 * 60 * 60 * 1000
const intervals = [2, 5, 12, 30, 60]

export function publicConcept({ streak: _streak, ...concept }: StoredConcept): Concept {
  return concept
}

// The same idea of the same lesson always gets the same id.
export const conceptId = (lesson: string, idea: string) => lesson + ':' + idea

export function newConcept(
  l: { id: string; subject: string; ideas: Idea[] },
  idea: Idea,
  exists: (concept: string) => boolean,
  learned: number,
): StoredConcept {
  return {
    id: conceptId(l.id, idea.id),
    subject: l.subject,
    title: idea.title,
    claim: idea.claim,
    needs: groundwork(l, idea, exists),
    lesson: l.id,
    learned,
    strength: 'new',
    due: learned + day,
    streak: 0,
  }
}

// The concepts an idea rests on. One that isn't on the map (its idea was
// skipped, or the learner took it off) is replaced by what it rests on itself.
function groundwork(
  l: { id: string; ideas: Idea[] },
  idea: Idea,
  exists: (concept: string) => boolean,
): string[] {
  const found = new Set<string>()
  const seen = new Set<string>()
  const visit = (i: Idea) => {
    if (seen.has(i.id)) return
    seen.add(i.id)
    for (const n of i.needs) {
      const need = l.ideas.find((x) => x.id === n)
      if (!need) continue
      const concept = conceptId(l.id, n)
      if (need.state === 'landed' && exists(concept)) found.add(concept)
      else visit(need)
    }
    for (const b of i.builds ?? []) if (exists(b)) found.add(b)
  }
  visit(idea)
  return [...found]
}

// The concepts that change when one is forgotten: those that rested on it now
// rest on what it rested on.
export function reconnect(all: StoredConcept[], gone: StoredConcept): StoredConcept[] {
  return all
    .filter((c) => c.id !== gone.id && c.needs.includes(gone.id))
    .map((c) => ({
      ...c,
      needs: [...new Set(c.needs.flatMap((n) => (n === gone.id ? gone.needs : [n])))].filter(
        (n) => n !== c.id,
      ),
    }))
}

// How one practice problem changes a concept it needed.
export function practiced(
  c: StoredConcept,
  how: { outcome: Outcome; hints: number; guessed: boolean },
  now: number,
): StoredConcept {
  const base = { ...c, practiced: now }
  if (how.outcome === 'wrong') return { ...base, strength: 'shaky', streak: 0, due: now }
  if (how.outcome === 'partly' || how.hints || how.guessed)
    return { ...base, strength: 'shaky', streak: 0, due: now + day }
  // Only a success after a real pause earns a longer one, so four problems on
  // one evening don't count as four intervals.
  const early = c.strength === 'solid' && now < c.due
  const streak = early ? Math.max(1, c.streak) : c.streak + 1
  const pause = intervals[Math.min(streak, intervals.length) - 1] * day
  return { ...base, strength: 'solid', streak, due: now + pause }
}

// What is most worth practicing: overdue before the rest, shaky before others.
export function mostDue<T extends Concept>(all: T[], now: number): T[] {
  const rank = (c: Concept) => (c.due <= now ? 0 : 2) + (c.strength === 'shaky' ? 0 : 1)
  return [...all].sort((a, b) => rank(a) - rank(b) || a.due - b.due)
}

export const maxLearned = 40
// The concepts a plan may build on. Those the plan already uses come first, so
// a revised plan can keep them; then the same subject; then the most recent.
export function relevant<T extends Concept>(l: { subject: string; ideas: Idea[] }, all: T[]): T[] {
  const used = new Set(l.ideas.flatMap((i) => i.builds ?? []))
  const rank = (c: Concept) => (used.has(c.id) ? 0 : c.subject === l.subject ? 1 : 2)
  const recent = (c: Concept) => Math.max(c.learned, c.practiced ?? 0)
  return [...all].sort((a, b) => rank(a) - rank(b) || recent(b) - recent(a)).slice(0, maxLearned)
}
