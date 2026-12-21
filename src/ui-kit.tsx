// Shared UI pieces every view and panel uses (docs/DESIGN-STANDARD.md §3.2).
// Reuse these instead of a panel-specific error line, empty state or crash
// handler, so every tool looks and behaves the same and themes in one place.

import { Component, type ErrorInfo, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { AlertTriangle, MessageSquareText, RotateCcw } from 'lucide-react'
import { openFeedback, recordError } from './feedback/capture.js'
import { call } from './ui-base.js'

// An error tied to a control or a panel. Says what happened and what to do.
export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p className="error-note" role="alert">
      {children}
    </p>
  )
}

// What goes here when there is nothing yet: one sentence and at most one action.
export function EmptyState({
  icon: Icon,
  title,
  action,
}: {
  icon: LucideIcon
  title: string
  action?: ReactNode
}) {
  return (
    <div className="empty-state">
      <Icon size={22} strokeWidth={1.6} />
      <p>{title}</p>
      {action}
    </div>
  )
}

// Keeps one crashing panel from taking the window down. Records the crash for
// Vector Lab (category only) and offers to reload the panel or report it.
export class PanelBoundary extends Component<
  { kind: string; title: string; children: ReactNode },
  { error?: Error; attempt: number }
> {
  state: { error?: Error; attempt: number } = { attempt: 0 }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, _info: ErrorInfo) {
    recordError(this.props.kind + ' panel: ' + (error?.message || 'crashed'))
    void call('rendererFault', { source: 'panel' }).catch(() => {})
  }
  render() {
    const { error, attempt } = this.state
    if (!error) return <PanelAttempt key={attempt}>{this.props.children}</PanelAttempt>
    return (
      <div className="panel-crash" role="alert">
        <AlertTriangle size={22} />
        <h3>{this.props.title} stopped working</h3>
        <p>
          The rest of Vector is fine. Reload the panel to try again, or report it so Vector Lab can fix it.
        </p>
        <div className="flex">
          <button
            className="primary"
            onClick={() => this.setState({ error: undefined, attempt: attempt + 1 })}
          >
            <RotateCcw size={14} />
            Reload panel
          </button>
          <button
            className="secondary"
            onClick={() =>
              openFeedback({
                kind: 'bug',
                message: `The ${this.props.title} panel stopped working.\n\nWhat I was doing: `,
                element: { role: 'panel', label: this.props.title, panel: this.props.kind },
              })
            }
          >
            <MessageSquareText size={14} />
            Report
          </button>
        </div>
      </div>
    )
  }
}
// Remounts the panel's children on Reload.
function PanelAttempt({ children }: { children: ReactNode }) {
  return <>{children}</>
}
