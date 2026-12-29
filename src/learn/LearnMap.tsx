// The plan map: ideas as a graph from what the learner has to their goal.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Check, Circle, CircleDot, SkipForward } from 'lucide-react'
import { layoutPlan } from './layout.js'
import { useWidth } from './LearnParts.js'
import type { Concept, Idea } from './types.js'

const states = {
  todo: { icon: Circle, label: 'Not started' },
  current: { icon: CircleDot, label: 'Learning now' },
  landed: { icon: Check, label: 'Understood' },
  skipped: { icon: SkipForward, label: 'Skipped' },
}

export function PlanMap({
  ideas,
  concepts,
  taught,
  onVisit,
  jump = false,
}: {
  ideas: Idea[]
  // Everything learned so far, to name what an idea builds on.
  concepts?: Concept[]
  // Ideas the lesson has something to show for.
  taught: Set<string>
  onVisit: (idea: string) => void
  // Scroll to an idea as soon as it is picked. Off where the map would scroll
  // out of view with its claim unread; a button does it instead.
  jump?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const width = useWidth(box)
  const [picked, pick] = useState('')
  const claim = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Below a tall map the claim could open out of sight.
    if (picked) claim.current?.scrollIntoView({ block: 'nearest' })
  }, [picked])
  const map = useMemo(
    () => layoutPlan(ideas, { width, minWidth: width > 480 ? 150 : 112, maxWidth: width > 480 ? 210 : 190 }),
    [ideas, width],
  )
  const byId = new Map(ideas.map((idea) => [idea.id, idea]))
  const idea = byId.get(picked)
  const needs = idea?.needs.flatMap((id) => byId.get(id)?.title || []) || []
  const builds = idea?.builds?.flatMap((id) => concepts?.find((c) => c.id === id)?.title || []) || []
  const related = (from: string, to: string) => !!idea && (from === idea.id || to === idea.id)
  return (
    <div className="learn-map">
      <div ref={box} className="learn-graph" style={{ height: map.height }}>
        <svg width={map.width} height={map.height} aria-hidden="true">
          {[...map.edges]
            .sort((a, b) => Number(related(a.from, a.to)) - Number(related(b.from, b.to)))
            .map((edge) => (
              <path
                key={edge.from + ' ' + edge.to}
                d={edge.d}
                className={related(edge.from, edge.to) ? 'related' : undefined}
              />
            ))}
        </svg>
        {map.nodes.map((node) => {
          const it = byId.get(node.id)!,
            { icon: Icon, label } = states[it.state]
          return (
            <button
              key={node.id}
              className="learn-node"
              data-state={it.state}
              aria-label={`${it.title}. ${label}`}
              aria-expanded={picked === node.id}
              title={`${it.title} · ${label}`}
              style={{ left: node.x, top: node.y, width: node.w, height: node.h }}
              onClick={() => {
                pick(picked === node.id ? '' : node.id)
                if (jump && picked !== node.id && taught.has(node.id)) onVisit(node.id)
              }}
            >
              <Icon size={14} />
              <span>{it.title}</span>
            </button>
          )
        })}
      </div>
      {idea ? (
        <div ref={claim} className="learn-claim" role="status">
          <small>{states[idea.state].label}</small>
          <strong>{idea.title}</strong>
          <p>{idea.claim}</p>
          {needs.length > 0 && <small>Rests on: {needs.join(', ')}</small>}
          {builds.length > 0 && <small>Builds on: {builds.join(', ')}</small>}
          {taught.has(idea.id) && (
            <button className="learn-quiet" onClick={() => onVisit(idea.id)}>
              Show in the lesson
              <ArrowRight size={14} />
            </button>
          )}
        </div>
      ) : (
        <small className="learn-map-hint">Select an idea to see what it says.</small>
      )}
    </div>
  )
}
