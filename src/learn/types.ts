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
// Requests (window.room.call). All work without an open project:
//   learnList    {}                                     → LearnList
//   learnGet     {lesson}                               → Lesson
//   learnCreate  {goal, background?, subject?, subjectName?, model} → {id}
//   learnAnswer  {lesson, question, answer: AnswerInput}
//   learnAsk     {lesson, text}   a question to the tutor; does not advance.
//                                 In the plan phase it asks for a changed plan.
//   learnBegin   {lesson}         accept the plan and start teaching
//   learnSkip    {lesson}         measure: go to the plan. teach: next idea
//   learnStop    {lesson}         stop the running tutor call
//   learnRetry   {lesson}         run the interrupted or failed step again
//   learnModel   {lesson, model}
//   learnRename  {lesson, title}
//   learnDelete  {lesson}
// Requests that start the tutor return as soon as the input is saved.
//
// Events (window.room.subscribe) have thread 'learn:<lesson id>':
//   {text}                a piece of the reply being written (Markdown)
//   {text:'', replace:true}  the lesson changed: drop the partial reply and
//                            fetch it again
// A null event means anything may have changed (also sent on reconnect).

export type Phase = 'measure' | 'plan' | 'teach' | 'done'
export type Purpose = 'measure' | 'predict' | 'check'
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
      kind: 'teach' | 'repair' | 'reply' | 'summary'
    }
  | { type: 'learner'; id: string; at: number; text: string }
  | Question

export type Idea = {
  id: string
  title: string
  // The one claim the learner should end up finding obvious.
  claim: string
  // Ideas it rests on. Always earlier in the list; the graph has no cycles.
  needs: string[]
  state: 'todo' | 'current' | 'landed' | 'skipped'
}
export type LessonSummary = {
  id: string
  subject: string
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
  'learnModel',
  'learnRename',
  'learnDelete',
] as const
export type LearnOp = (typeof learnOps)[number]
