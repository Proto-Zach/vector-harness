// Keep the UI boundary small. Account snapshots can contain profile metadata,
// payment options, and session history that have no place in the usage meter.
export type UsageWindow = { label: string; usedPercent: number; resetsAt?: number }
// inputTokens counts every input token once. cacheReadTokens and
// cacheWriteTokens are the parts of it read from and written to the provider's
// prompt cache, so the meter can show whether caching works.
export type UsageReport = {
  windows?: UsageWindow[]
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}
export type ProviderUsage = Partial<Record<'codex' | 'claude', UsageWindow[]>>

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function percentage(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
}

function windowOf(label: string, usedPercent: number, reset: number): UsageWindow {
  return Number.isSafeInteger(reset) && reset > 0 && reset <= 8_640_000_000_000_000
    ? { label, usedPercent, resetsAt: reset }
    : { label, usedPercent }
}

function duration(mins: unknown, fallback: string) {
  if (typeof mins !== 'number' || !Number.isSafeInteger(mins) || mins <= 0) return fallback
  if (mins % 1440 === 0) return mins / 1440 + '-day'
  if (mins % 60 === 0) return mins / 60 + '-hour'
  return mins + '-minute'
}

export function codexWindows(result: unknown): UsageWindow[] {
  const snapshot = object(result)
  // The multi-bucket view mirrors the default snapshot. Count it only once.
  const limits = object(object(snapshot.rateLimitsByLimitId).codex ?? snapshot.rateLimits)
  const windows: UsageWindow[] = []
  for (const key of ['primary', 'secondary']) {
    const { usedPercent, resetsAt, windowDurationMins } = object(limits[key])
    if (!percentage(usedPercent)) continue
    const label = duration(windowDurationMins, key === 'primary' ? 'Primary' : 'Secondary')
    windows.push(windowOf(label, usedPercent, typeof resetsAt === 'number' ? resetsAt * 1000 : NaN))
  }
  return windows
}

// Anthropic's get_usage control response expresses utilization on a 0–100
// scale, with ISO dates. This is a different format from rate_limit_event.
export function claudeWindows(result: unknown): UsageWindow[] {
  const snapshot = object(result)
  if (snapshot.rate_limits_available !== true) return []
  const limits = object(snapshot.rate_limits)
  const windows: UsageWindow[] = []
  for (const [key, label] of Object.entries({
    five_hour: '5-hour',
    seven_day: '7-day',
    seven_day_opus: '7-day · Opus',
    seven_day_sonnet: '7-day · Sonnet',
    seven_day_oauth_apps: '7-day · OAuth apps',
  })) {
    const { utilization, utilization_precise, resets_at } = object(limits[key])
    const used = percentage(utilization_precise) ? utilization_precise : utilization
    if (!percentage(used)) continue
    const reset =
      typeof resets_at === 'string' && /^\d{4}-\d\d-\d\dT/.test(resets_at) ? Date.parse(resets_at) : NaN
    windows.push(windowOf(label, used, reset))
  }
  return windows
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function responseTokens(provider: 'claude' | 'codex', data: unknown): UsageReport | undefined {
  const info = object(data)
  const input = provider === 'claude' ? info.input_tokens : info.inputTokens
  const output = provider === 'claude' ? info.output_tokens : info.outputTokens
  const report: UsageReport = {}
  // Codex's inputTokens already includes cache reads. Claude reports each
  // of these counts separately, including cache creation at every TTL.
  if (count(input)) {
    const cached = provider === 'claude' ? (info.cache_read_input_tokens ?? 0) : (info.cachedInputTokens ?? 0)
    const created = provider === 'claude' ? (info.cache_creation_input_tokens ?? 0) : 0
    const total = provider === 'claude' ? input + Number(cached) + Number(created) : input
    if (count(cached) && count(created) && count(total) && cached + created <= total) {
      report.inputTokens = total
      if (cached) report.cacheReadTokens = cached
      if (created) report.cacheWriteTokens = created
    }
  }
  if (count(output)) report.outputTokens = output
  if (report.inputTokens !== undefined || report.outputTokens !== undefined) return report
}
