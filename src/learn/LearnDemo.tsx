// A demo in tutor text: a drawing with sliders, and a play button if time runs.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play, RotateCcw } from 'lucide-react'
import { IconBtn } from '../ui-base.js'
import { GraphView, say, SketchView } from './LearnDrawing.js'
import type { Demo, Slider } from './demos.js'

export function DemoView({ demo }: { demo: Demo }) {
  const { play } = demo
  const [values, setValues] = useState(demo.start)
  const [running, setRunning] = useState(false)
  const last = useRef<ReturnType<Demo['at']>>(undefined)
  const now = useMemo(() => {
    try {
      last.current = demo.at(values)
    } catch {
      // Checked at the ends of every slider, but a formula can still have a gap.
    }
    return last.current
  }, [demo, values])
  useEffect(() => {
    if (!running || !play) return
    let frame = 0
    let before = performance.now()
    const tick = (at: number) => {
      // A window that was hidden doesn't leap ahead.
      const passed = Math.min(100, at - before) / 1000
      before = at
      setValues((v) => {
        const next = v[play.name] + passed * play.speed
        return { ...v, [play.name]: next > play.to ? play.from : next }
      })
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [running, play])
  const moved = Object.keys(demo.start).some((name) => values[name] !== demo.start[name])
  const slider = (s: Slider) => (
    <label key={s.name}>
      <span>
        {s.label}
        <b>{say(s === play ? Math.round(values[s.name] * 10) / 10 : values[s.name])}</b>
      </span>
      <input
        type="range"
        min={s.from}
        max={s.to}
        step={s === play ? 'any' : s.step}
        value={values[s.name]}
        onChange={(e) => {
          if (s === play) setRunning(false)
          setValues({ ...values, [s.name]: Number(e.target.value) })
        }}
      />
    </label>
  )
  return (
    <div className="learn-demo">
      {now?.sketch && <SketchView sketch={now.sketch} still />}
      {now?.graph && <GraphView graph={now.graph} />}
      {now && now.shown.length > 0 && (
        <dl>
          {now.shown.map((s) => (
            <div key={s.label}>
              <dt>{s.label}</dt>
              <dd>{Number.isFinite(s.value) ? say(Number(s.value.toPrecision(3))) : '–'}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="learn-demo-controls">
        {play && (
          <div className="learn-demo-play">
            <IconBtn title={running ? 'Pause' : 'Play'} onClick={() => setRunning(!running)}>
              {running ? <Pause size={16} /> : <Play size={16} />}
            </IconBtn>
            {slider(play)}
          </div>
        )}
        {demo.sliders.map(slider)}
      </div>
      <button className="learn-quiet" disabled={!moved || running} onClick={() => setValues(demo.start)}>
        <RotateCcw size={13} />
        Reset
      </button>
    </div>
  )
}
