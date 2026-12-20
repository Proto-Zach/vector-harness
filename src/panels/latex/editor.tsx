// The source editor: CodeMirror 6 (MIT) with the stex mode from
// @codemirror/legacy-modes, LaTeX completions, compile problems in the gutter
// and keyboard shortcuts for save, compile and jumping to the PDF.

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { EditorState, type Extension } from '@codemirror/state'
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  StreamLanguage,
  syntaxHighlighting,
} from '@codemirror/language'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete'
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint'
import { tags as t } from '@lezer/highlight'
import { latexCompletions, type RefSource } from './completions.js'
import type { Issue } from '../../services/latex-log.js'

export type EditorHandle = {
  goto: (line: number) => void
  cursorLine: () => number
  focus: () => void
  // Replaces the text (after a change on disk), keeping the cursor and scroll.
  reload: (text: string) => void
}
type Props = {
  file: string
  text: string
  issues: Issue[]
  refs: RefSource
  onChange: (text: string) => void
  onSave: () => void
  onCompile: () => void
  onSyncToPdf: (line: number) => void
}

const highlight = HighlightStyle.define([
  { tag: t.keyword, color: '#7cc4ff' },
  { tag: [t.tagName, t.typeName], color: '#c39bff' },
  { tag: t.atom, color: '#f5c46b' },
  { tag: t.number, color: '#f5a06b' },
  { tag: t.comment, color: '#7d8590', fontStyle: 'italic' },
  { tag: t.string, color: '#a6d68a' },
  { tag: t.bracket, color: '#d0cfcc' },
  { tag: [t.meta, t.processingInstruction], color: '#ff9fb2' },
  { tag: t.variableName, color: '#9fd0ff' },
  { tag: t.invalid, color: '#ff6b6b' },
])

const theme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: 'var(--bg)', color: 'var(--fg)', fontSize: '13.5px' },
    '.cm-scroller': { fontFamily: 'ui-monospace, "Cascadia Code", Consolas, monospace', lineHeight: '1.55' },
    '.cm-gutters': {
      backgroundColor: 'var(--panel)',
      color: '#77767a',
      border: 'none',
      borderRight: '1px solid var(--line)',
    },
    '.cm-activeLine': { backgroundColor: '#ffffff08' },
    '.cm-activeLineGutter': { backgroundColor: '#ffffff10', color: 'var(--fg)' },
    '.cm-cursor': { borderLeftColor: 'var(--accent)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: '#3a5b8a88 !important',
    },
    '.cm-tooltip': { backgroundColor: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--fg)' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: 'var(--active)',
      color: 'var(--fg)',
    },
    '.cm-panels': { backgroundColor: 'var(--panel)', color: 'var(--fg)' },
    '.cm-panels input, .cm-panels button': {
      color: 'var(--fg)',
      backgroundColor: 'var(--bg)',
      border: '1px solid var(--line)',
    },
    '.cm-searchMatch': { backgroundColor: '#f5c46b33' },
    '.cm-flash': { backgroundColor: '#95baff33', transition: 'background-color 1s' },
  },
  { dark: true },
)

const Editor = forwardRef<EditorHandle, Props>(function Editor(props, ref) {
  const box = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  // Editor states per file keep undo history when switching files.
  const states = useRef(new Map<string, EditorState>())
  const latest = useRef(props)
  latest.current = props
  // Set while the text is replaced from disk, so it doesn't count as an edit.
  const quiet = useRef(false)

  const extensions = (): Extension[] => [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    autocompletion({ override: [latexCompletions(() => latest.current.refs)], activateOnTyping: true }),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    lintGutter(),
    StreamLanguage.define(stex),
    syntaxHighlighting(highlight),
    EditorView.lineWrapping,
    theme,
    keymap.of([
      { key: 'Mod-s', preventDefault: true, run: () => (latest.current.onSave(), true) },
      { key: 'Mod-Enter', preventDefault: true, run: () => (latest.current.onCompile(), true) },
      {
        key: 'Mod-Alt-ArrowRight',
        preventDefault: true,
        run: (v) => (
          latest.current.onSyncToPdf(v.state.doc.lineAt(v.state.selection.main.head).number),
          true
        ),
      },
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && !quiet.current) latest.current.onChange(u.state.doc.toString())
    }),
  ]

  useEffect(() => {
    const v = new EditorView({
      parent: box.current!,
      state: EditorState.create({ doc: props.text, extensions: extensions() }),
    })
    view.current = v
    states.current.set(props.file, v.state)
    return () => v.destroy()
  }, [])

  // Switching files swaps in that file's saved state.
  const shown = useRef(props.file)
  useEffect(() => {
    const v = view.current
    if (!v || shown.current === props.file) return
    states.current.set(shown.current, v.state)
    shown.current = props.file
    const saved = states.current.get(props.file)
    v.setState(
      saved && saved.doc.toString() === props.text
        ? saved
        : EditorState.create({ doc: props.text, extensions: extensions() }),
    )
    applyIssues(v, props.issues, props.file)
  }, [props.file, props.text])

  useEffect(() => {
    if (view.current) applyIssues(view.current, props.issues, props.file)
  }, [props.issues, props.file])

  useImperativeHandle(ref, () => ({
    goto(line) {
      const v = view.current
      if (!v) return
      const l = v.state.doc.line(Math.max(1, Math.min(line, v.state.doc.lines)))
      v.dispatch({
        selection: { anchor: l.from },
        effects: EditorView.scrollIntoView(l.from, { y: 'center' }),
      })
      v.focus()
    },
    cursorLine() {
      const v = view.current
      return v ? v.state.doc.lineAt(v.state.selection.main.head).number : 1
    },
    focus() {
      view.current?.focus()
    },
    reload(text) {
      const v = view.current
      if (!v || v.state.doc.toString() === text) return
      const head = Math.min(v.state.selection.main.head, text.length)
      quiet.current = true
      try {
        v.dispatch({
          changes: { from: 0, to: v.state.doc.length, insert: text },
          selection: { anchor: head },
        })
      } finally {
        quiet.current = false
      }
    },
  }))

  return <div className="latex-editor" ref={box} />
})
export default Editor

function applyIssues(v: EditorView, issues: Issue[], file: string) {
  const doc = v.state.doc
  const diagnostics: Diagnostic[] = []
  for (const i of issues) {
    if (i.file !== file || !i.line || i.level === 'info') continue
    if (i.line > doc.lines) continue
    const line = doc.line(i.line)
    diagnostics.push({
      from: line.from,
      to: line.to,
      severity: i.level === 'error' ? 'error' : i.level === 'warning' ? 'warning' : 'info',
      message: i.message + (i.context ? '\n' + i.context : ''),
    })
  }
  v.dispatch(setDiagnostics(v.state, diagnostics))
}
