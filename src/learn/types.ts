// Learn mode's contract between the main process (src/learn/service.ts) and
// the window (src/learn/LearnUI.tsx). Shared by both, so no React, Electron or
// Node imports here.
//
// A lesson moves through four phases:
//   measure  the tutor asks questions to find where understanding ends
//   plan     the learner sees the map of ideas and starts, or asks for changes
//   teach    one idea at a time: predict, explain, check, repair if needed
//   done     every idea landed (or was skipped) and the lesson was summed up
//
// A practice session is a Lesson with kind 'practice'. It skips the phases
// above: phase 'practice' poses one problem at a time (purpose 'problem'), each
// needing one or more learned ideas that it doesn't name, then 'done'. The
// learner may ask for hints before answering. After an answer the tutor writes
// feedback (tutor entry, kind 'feedback') and the next problem or the summary.
// `ideas` stays empty; done and total count problems.
//
// Every idea that lands becomes a Concept. Concepts outlive their lesson and
// form the knowledge map. Later plans see them and can build on them.
//
// Requests (window.room.call). All work without an open project:
//   learnList    {}                                     → LearnList
//   learnGet     {lesson}                               → Lesson
//   learnCreate  {goal, background?, material? or pdf?, research?, subject?, subjectName?, model} → Lesson
//   learnAnswer  {lesson, question, answer: AnswerInput}
//   learnAsk     {lesson, text}   a question to the tutor; does not advance.
//                                 In the plan phase it asks for a changed plan.
//   learnBegin   {lesson}         accept the plan and start teaching
//   learnSkip    {lesson}         measure: go to the plan. teach: next idea.
//                                 practice: next problem
//   learnStop    {lesson}         stop the running tutor call
//   learnRetry   {lesson}         run the interrupted or failed step again
//   learnNoResearch {lesson}      stop looking things up; the lesson goes on
//   learnModel   {lesson, model}
//   learnRename  {lesson, title}
//   learnDelete  {lesson}          its concepts stay on the map
//   learnPractice {concepts?, subject?, model, total?} → Lesson
//                                  practise these concepts, or else what is most
//                                  due in the subject, or anywhere
//   learnHint    {lesson}          the next, slightly larger hint for the open problem
//   learnMap     {}                → KnowledgeMap
//   learnForget  {concept}         take a concept off the map, with its cards
//   learnCards   {}                → Card[]
//   learnMakeCards {lesson}        the tutor writes cards for the learned ideas of
//                                  the lesson that have none
//   learnSaveCard {card?, subject?, front, back}   change a card, or add one
//   learnGrade   {card, grade}     how well it was remembered; sets when it is next due
//   learnDropCard {card}
// Requests that start the tutor return as soon as the input is saved.
//
// Events (window.room.subscribe) have thread 'learn:<lesson id>':
//   {text}                a piece of the reply being written (Markdown)
//   {text:'', replace:true}  the lesson changed: drop the partial reply and
//                            fetch it again
// A null event means anything may have changed (also sent on reconnect).

export type Phase = 'measure' | 'plan' | 'teach' | 'practice' | 'done'
export type LessonKind = 'lesson' | 'practice'
export type Purpose = 'measure' | 'predict' | 'check' | 'problem'
// Hints a problem can give before it is answered.
export const maxHints = 3
export const maxMaterial = 12000
// Pages of a PDF one lesson may cover, and the characters on them together.
export const maxPages = 60
export const maxPdfText = 400000
// A practice session covers at most this many concepts. Given more, it takes
// the most due ones. It has 1 to maxProblems problems.
export const maxTargets = 6
export const maxProblems = 8
export const confidences = ['guess', 'unsure', 'sure'] as const
export type Confidence = (typeof confidences)[number]
export const confidenceLabels: Record<Confidence, string> = {
  guess: 'Guessing',
  unsure: 'Not sure',
  sure: 'Sure',
}

export type AnswerInput = {
  // The chosen option's id for a choice question.
  choice?: string
  // The learner's words for an open question.
  text?: string
  // "I don't know": no choice or text needed.
  dontKnow?: boolean
  confidence?: Confidence
  // The learner's reasoning, typed out loud. Optional on every question.
  thinking?: string
}
export type Answer = AnswerInput & { at: number }

export type Question = {
  type: 'question'
  id: string
  at: number
  purpose: Purpose
  kind: 'choice' | 'open'
  // The idea it belongs to, once there is a plan.
  idea?: string
  prompt: string
  // Already shuffled.
  options?: { id: string; text: string }[]
  answer?: Answer
  // Everything below is left out until the question is answered.
  // The right option's id.
  correct?: string
  // Choice: set when answered. Open: set once the tutor has judged it.
  verdict?: 'right' | 'partly' | 'wrong'
  // Why the right answer is right.
  why?: string
  // Problems only. Hints given so far, smallest first.
  hints?: string[]
  // Problems only: the concepts it needs. Like the key, left out until the
  // question is answered or skipped, because finding them is part of the problem.
  concepts?: string[]
  // The learner skipped past it.
  skipped?: boolean
}
export type Entry =
  | {
      type: 'tutor'
      id: string
      at: number
      text: string
      idea?: string
      kind: 'teach' | 'repair' | 'reply' | 'feedback' | 'summary'
    }
  // idea: the one being taught when it was written.
  | { type: 'learner'; id: string; at: number; text: string; idea?: string }
  | Question

// One page of a PDF, as text. n counts from the first page of the file.
export type Page = { n: number; text: string }
export type PdfInput = { name: string; pages: Page[] }

// A page found on the web for the lesson. The tutor cites the first one as [s1].
export type Source = { title: string; url: string; says: string }
export type Research = {
  state: 'working' | 'done' | 'stopped' | 'failed'
  // The plan is due and waits for it.
  awaited?: boolean
  sources: Source[]
  // Why it failed.
  error?: string
}

export type Idea = {
  id: string
  title: string
  // The one claim the learner should end up finding obvious.
  claim: string
  // Ideas it rests on. Always earlier in the list; the graph has no cycles.
  needs: string[]
  // Concepts from earlier lessons it builds on.
  builds?: string[]
  // Pages of the lesson's PDF that cover it.
  pages?: number[]
  state: 'todo' | 'current' | 'landed' | 'skipped'
}
export type LessonSummary = {
  id: string
  subject: string
  kind: LessonKind
  title: string
  phase: Phase
  // The tutor is working now.
  working: boolean
  // Landed or skipped ideas, and all ideas (0 before the plan).
  done: number
  total: number
  updated: number
}
export type Lesson = LessonSummary & {
  goal: string
  background?: string
  // Text the lesson is about, such as a reply from a Work chat.
  material?: string
  // The PDF the lesson is about. Its text stays in the main process.
  pdf?: { name: string; from: number; to: number }
  // What was looked up on the web for it, if the learner asked for that.
  research?: Research
  model: string
  // What the tutor concluded the learner already holds, once measured.
  known?: string
  ideas: Idea[]
  entries: Entry[]
  // The last step failed or was stopped. learnRetry runs it again.
  error?: string
  created: number
}
export type Subject = { id: string; name: string }
export type LearnList = { subjects: Subject[]; lessons: LessonSummary[] }

export type Strength = 'new' | 'shaky' | 'solid'
export type Concept = {
  id: string
  subject: string
  title: string
  claim: string
  // Concept ids it rests on, from the same lesson or earlier ones. No cycles.
  needs: string[]
  // Where it was learned. The lesson may have been deleted since.
  lesson: string
  learned: number
  practiced?: number
  // From practice only: 'new' until first practised.
  strength: Strength
  // When it is next worth practising.
  due: number
}

export const grades = ['again', 'hard', 'good', 'easy'] as const
export type Grade = (typeof grades)[number]
export const maxFront = 600
export const maxBack = 1200
export type Card = {
  id: string
  subject: string
  // What it was made from. A card the learner wrote has neither.
  lesson?: string
  concept?: string
  front: string
  back: string
  added: number
  due: number
  reviewed?: number
  // Days until it comes back, 0 until it is first remembered (cards.ts).
  interval: number
  ease: number
}
export type KnowledgeMap = { concepts: Concept[] }

export const learnOps = [
  'learnList',
  'learnGet',
  'learnCreate',
  'learnAnswer',
  'learnAsk',
  'learnBegin',
  'learnSkip',
  'learnStop',
  'learnRetry',
  'learnNoResearch',
  'learnModel',
  'learnRename',
  'learnDelete',
  'learnPractice',
  'learnHint',
  'learnMap',
  'learnForget',
  'learnCards',
  'learnMakeCards',
  'learnSaveCard',
  'learnGrade',
  'learnDropCard',
] as const
export type LearnOp = (typeof learnOps)[number]
