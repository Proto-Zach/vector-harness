import type { DatabaseSync } from 'node:sqlite'
import type { Model, SubscriptionUsage } from './shared.js'
import type { UsageReport, ProviderUsage } from './usage.js'

// Account limits are snapshots. Token totals count only model responses observed
// in this installation and never estimate subscription percentages.
export class Meter {
  readonly usage: SubscriptionUsage = {}
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS model_usage(
        provider TEXT, model TEXT, label TEXT, started INTEGER,
        input INTEGER, output INTEGER, PRIMARY KEY(provider,model)
    )`)
    // Added with prompt-cache metrics. Older databases gain the columns here.
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(model_usage)')
        .all()
        .map((c) => String(c.name)),
    )
    for (const name of ['cache_read', 'cache_write'])
      if (!columns.has(name)) db.exec(`ALTER TABLE model_usage ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`)
    this.load()
  }
  private load() {
    for (const provider of ['codex', 'claude'] as const) {
      const rows = this.db
        .prepare(
          'SELECT label,started,input,output,cache_read,cache_write FROM model_usage WHERE provider=? ORDER BY input+output DESC',
        )
        .all(provider)
      this.usage[provider] = {
        ...this.usage[provider],
        startedAt: rows.length ? Math.min(...rows.map((r) => Number(r.started))) : undefined,
        models: rows.map((r) => ({
          label: String(r.label),
          inputTokens: Number(r.input),
          outputTokens: Number(r.output),
          cacheReadTokens: Number(r.cache_read),
          cacheWriteTokens: Number(r.cache_write),
        })),
      }
    }
  }
  refresh(limits: ProviderUsage, status: Record<string, string>, since: number) {
    for (const p of ['codex', 'claude'] as const) {
      const item = this.usage[p]!
      if ((item.checkedAt || 0) > since) continue
      if (limits[p]?.length) {
        item.windows = limits[p]
        item.checkedAt = Date.now()
      } else if (!status[p]?.includes('signed in')) {
        delete item.windows
        delete item.checkedAt
      }
    }
  }
  record(model: Model, report: UsageReport) {
    const provider = model.provider
    if (provider !== 'claude' && provider !== 'codex') return
    const item = this.usage[provider]!
    if (report.windows?.length) {
      item.windows = report.windows
      item.checkedAt = Date.now()
    }
    const { inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0 } = report
    if (
      ![inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens].every(
        (v) => Number.isSafeInteger(v) && v >= 0,
      ) ||
      !(inputTokens + outputTokens) ||
      cacheReadTokens + cacheWriteTokens > inputTokens
    )
      return
    this.db
      .prepare(
        `INSERT INTO model_usage(provider,model,label,started,input,output,cache_read,cache_write)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(provider,model) DO UPDATE SET
        input=input+excluded.input,output=output+excluded.output,
        cache_read=cache_read+excluded.cache_read,cache_write=cache_write+excluded.cache_write`,
      )
      .run(
        provider,
        model.id,
        model.label,
        Date.now(),
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
      )
    this.load()
  }
}
