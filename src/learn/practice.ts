import type { Outcome } from './concepts.js'
import { describeDrawings } from './drawing.js'
import type { Reply, Step, Stored } from './tutor.js'
import { maxHints, type Concept, type Question } from './types.js'

// The practice half of the tutor: what each step asks for and what makes a
// reply usable. tutor.ts reads replies and builds the rest of the prompt.

export const defaultProblems = 4
const maxHintLength = 1200

// Copied when the session starts, so it can go on if a concept is forgotten.
export type Session = {
  targets: Pick<Concept, 'id' | 'title' | 'claim' | 'strength'>[]
  total: number
}

export const problems = (l: Pick<Stored, 'entries'>) =>
  l.entries.filter((e): e is Question => e.type === 'question' && e.purpose === 'problem')
export const moreProblems = (l: Stored) => problems(l).length < l.practice!.total

// The tutor knows the concepts as k1, k2 and so on.
const alias = (l: Stored, concept: string) =>
  'k' + (l.practice!.targets.findIndex((c) => c.id === concept) + 1)
const aliases = (l: Stored, q: Question) => (q.concepts ?? []).map((c) => alias(l, c)).join(', ')

// How well an answer used each concept its problem needed. The tutor may see a
// weakness behind a right answer, but never a success behind a wrong one.
export function outcomes(q: Question, reply: Reply): { concept: string; outcome: Outcome }[] {
  const order: Outcome[] = ['wrong', 'partly', 'right']
  const verdict = q.verdict ?? reply.verdict ?? 'wrong'
  const needed = q.concepts ?? []
  return needed.map((concept) => {
    const judged = q.answer?.dontKnow ? 'wrong' : (reply.outcomes?.[concept] ?? verdict)
    // One wrong step doesn't spoil the other ideas of the same problem.
    const outcome = needed.length > 1 || order.indexOf(judged) < order.indexOf(verdict) ? judged : verdict
    return { concept, outcome }
  })
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\s*_`$.]+/g, ' ')
    .trim()

export function checkHint(q: Question | undefined, hint: string): string[] {
  if (!hint) return ['There was no @@say section with the hint.']
  if (hint.length > maxHintLength) return ['The hint is too long. One or two sentences are enough.']
  const right = plain(q?.options?.find((o) => o.id === q.correct)?.text ?? '')
  // A short option such as "4" may well appear in a fair hint.
  return right.length >= 12 && plain(hint).includes(right)
    ? ['The hint repeats one of the options. Don’t give away the answer.']
    : []
}

export function checkPractice(l: Stored, step: Step, reply: Reply): string[] {
  const found: string[] = []
  const wantProblem = () => {
    if (!reply.question) found.push('There was no @@question. Write the next problem.')
    if (!reply.uses?.length) found.push('Name the ideas the problem needs with @@uses, such as k1.')
  }
  const wantClose = () => {
    if (reply.question) found.push('That was the last problem. Close the session instead of asking.')
  }
  if (step === 'problem') wantProblem()
  if (step === 'summary') {
    wantClose()
    if (!reply.say) found.push('There was no @@say section with the closing words.')
  }
  if (step === 'review') {
    const q = problems(l).findLast((p) => p.answer)!
    if (!reply.say) found.push('There was no @@say section with the feedback.')
    const verdict = q.verdict ?? reply.verdict
    const needed = q.concepts ?? []
    if (!q.answer?.dontKnow && verdict && verdict !== 'right' && needed.length > 1) {
      const missing = needed.filter((c) => !reply.outcomes?.[c])
      if (missing.length)
        found.push('@@outcome has no line for ' + missing.map((c) => alias(l, c)).join(', ') + '.')
      else if (needed.every((c) => reply.outcomes![c] === 'right'))
        found.push('The answer was not right, so at least one line of @@outcome must be partly or wrong.')
    }
    if (moreProblems(l)) {
      wantProblem()
      if (reply.summary) found.push('The session isn’t over. Write the next problem, not @@summary.')
    } else {
      wantClose()
      if (!reply.summary) found.push('There was no @@summary section.')
    }
  }
  return found
}

export const renderTargets = (l: Stored) =>
  l
    .practice!.targets.map((c, i) => `k${i + 1}. ${c.title}. ${c.claim} [${c.strength}]`.replace(/\s+/g, ' '))
    .join('\n')
// Finished problems only: what an open one needs is still a secret.
export const renderLog = (l: Stored, shorten: (s: string) => string) =>
  problems(l)
    .map((q, i) => ({ q, i }))
    .filter(({ q }) => q.answer || q.skipped)
    .map(({ q, i }) => {
      const result = q.skipped ? 'skipped' : (q.verdict ?? 'not judged yet')
      const hints = q.hints?.length ? `, hints: ${q.hints.length}` : ''
      return `${i + 1}. [${result}${hints}; needed ${aliases(l, q)}] ${shorten(describeDrawings(q.prompt))}`
    })
    .join('\n')

const aProblem = `@@uses
The ids of the ideas it needs, such as k1, k3. The learner doesn't see this until later.
@@question open
(or "@@question choice" with its options; then the problem and @@why)`
const problemRules = `A problem is a concrete situation that isn't in the record yet and can't be settled without one or more of the ideas to practice. Never name or restate an idea or say which one applies: finding that out is part of the problem.
- Where ideas connect, prefer a problem that needs two or three together. Come to every idea before repeating one, shaky ones first.
- Vary what you ask for: predict, explain, decide, estimate, find the mistake.
- Prefer an open question that a few sentences can answer. Use a choice when the wrong options would be truly tempting.
- After a right answer without hints, go clearly harder. After a miss, go easier and use the idea they missed again, even if another idea hasn’t come up yet. Otherwise stay at the same level.`
const closing =
  'Close the session in 40 to 120 words: what they can now use by themselves, which idea to come back to and why, and nothing they didn’t show. If nothing held, say so kindly.'

export function practiceTask(l: Stored, step: Step, verdict: string): string {
  const all = problems(l)
  const total = l.practice!.total
  if (step === 'hint') {
    const q = all.findLast((p) => !p.answer && !p.skipped)
    const given = q?.hints?.length ?? 0
    return `Step: give hint ${given + 1} of ${maxHints} for the problem under "Open question". It needs ${q ? aliases(l, q) : ''}.
Give the smallest push that helps from where they are, going one step beyond any earlier hint${given ? '' : '; the first only points to what deserves attention'}. Never state the answer, say which option is right or wrong, or do the last step for them.

Reply with:
@@say
The hint, one or two sentences.`
  }
  if (step === 'summary')
    return `Step: the practice is over. ${closing}

Reply with:
@@say
The closing words.`
  if (step === 'problem')
    return `Step: write problem ${all.length + 1} of ${total}.
${problemRules}

Reply with:
${aProblem}`
  const q = all.findLast((p) => p.answer)!
  const needed = (q.concepts ?? []).map((c) => alias(l, c))
  const judge = q.answer?.dontKnow
    ? ''
    : `@@outcome
${needed.map((k) => k + ': right, partly or wrong').join('\n')}
(how well their answer and reasoning used each idea the problem needed)
`
  return `Step: respond to their answer to problem ${all.length} of ${total}, which needed ${needed.join(', ')}.

Reply with:
${verdict}${judge}@@say
Feedback in about 40 to 140 words. Speak to their own reasoning: what holds, then the exact point where it breaks or what is missing, and how the ideas, now by name, settle the problem. If it was all right, say briefly what made it work. Don't mention what comes next.
${
  moreProblems(l)
    ? `${aProblem}\n\nThe question is problem ${all.length + 1}. ${problemRules}`
    : `@@summary\nThat was the last problem. ${closing}`
}`
}
