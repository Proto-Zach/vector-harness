/// <reference types="vite/client" />
import { ChevronRight, Gauge } from 'lucide-react'
import { useRoom, when } from './ui-base.js'
import './usage.css'

const names = { codex: 'Codex', claude: 'Claude' }
type Provider = keyof typeof names
const number = new Intl.NumberFormat()
const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, style: 'percent' })

function hasDate(at?: number): at is number {
  return typeof at === 'number' && Number.isFinite(new Date(at).getTime())
}

function formatPercent(value: number) {
  if (value > 0 && value < 0.1) return '<' + percent.format(0.001)
  if (value > 99.9 && value < 100) return '>' + percent.format(0.999)
  return percent.format(value / 100)
}

export function Usage({ provider }: { provider: Provider }) {
  const { v } = useRoom()
  const data = v.usage?.[provider]
  const windows = data?.windows?.filter((w) => Number.isFinite(w.usedPercent) && w.usedPercent >= 0) ?? []
  const models = data?.models ?? []
  const now = Date.now()
  return (
    <section className={'usage usage-' + provider} aria-label={names[provider] + ' usage'}>
      <div className="usage-line">
        <span>Plan usage</span>
        {hasDate(data?.checkedAt) && <small>Checked {when(data.checkedAt)}</small>}
      </div>
      {windows.length === 0 && <small>Plan limits unavailable.</small>}
      {windows.map(({ label, usedPercent, resetsAt }, index) => {
        const expired = hasDate(resetsAt) && resetsAt <= now
        const amount = formatPercent(usedPercent)
        return (
          <div className="usage-window" key={label + index} data-expired={expired}>
            <div className="usage-line">
              <span>{label}</span>
              <strong>{amount} used</strong>
            </div>
            <div
              className="usage-track"
              role="meter"
              aria-label={names[provider] + ' ' + label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.min(100, usedPercent)}
              aria-valuetext={amount + ' used'}
            >
              <span style={{ width: Math.min(100, usedPercent) + '%' }} />
            </div>
            {hasDate(resetsAt) && (
              <small>
                {expired ? 'Reset time passed · ' : 'Resets '}
                {when(resetsAt)}
              </small>
            )}
          </div>
        )
      })}
      {models.length > 0 ? (
        <details className="usage-counts">
          <summary>
            Tokens in Vector only · {number.format(models.length)} {models.length === 1 ? 'model' : 'models'}
          </summary>
          {hasDate(data?.startedAt) && <small>Since {when(data.startedAt)}</small>}
          <table aria-label={names[provider] + ' token counts in Vector'}>
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col">Input</th>
                <th scope="col">Output</th>
                <th scope="col">Total</th>
                <th scope="col" title="Share of input read from the provider's prompt cache">
                  From cache
                </th>
              </tr>
            </thead>
            <tbody>
              {models.map(({ label, inputTokens, outputTokens, cacheReadTokens = 0 }, index) => (
                <tr key={label + index}>
                  <th scope="row">{label}</th>
                  <td>{number.format(inputTokens)}</td>
                  <td>{number.format(outputTokens)}</td>
                  <td>{number.format(inputTokens + outputTokens)}</td>
                  <td>{inputTokens ? Math.round((100 * cacheReadTokens) / inputTokens) + '%' : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : (
        <small>No token counts recorded in Vector yet.</small>
      )}
    </section>
  )
}

export function UsageSummary() {
  const { v, dialog } = useRoom()
  const now = Date.now()
  const highest = (['codex', 'claude'] as const)
    .flatMap((provider) => (v.usage?.[provider]?.windows ?? []).map((w) => ({ ...w, provider })))
    .filter(
      (w) =>
        Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && (!hasDate(w.resetsAt) || w.resetsAt > now),
    )
    .sort((a, b) => b.usedPercent - a.usedPercent)[0]
  const detail =
    highest &&
    names[highest.provider] + ' · ' + highest.label + ' · ' + formatPercent(highest.usedPercent) + ' used'
  return (
    <button
      type="button"
      className="usage-summary"
      title={detail || 'View usage in Connections'}
      onClick={() => dialog('connections')}
    >
      <Gauge size={16} />
      <span className="grow cut">
        Plan usage
        {detail && <small className="cut">{detail}</small>}
      </span>
      <ChevronRight size={14} />
    </button>
  )
}
