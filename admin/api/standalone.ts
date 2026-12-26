import { randomUUID } from 'node:crypto'
import data from '../../contracts/v1/fixtures/admin.json' with { type: 'json' }
import { checkedRun, valid, type Catalog, type Item, type Run, type SyncAdapter } from './contracts.ts'
import { ApiError } from './errors.ts'

// Explicit offline wiring. A missing publisher must never look like a completed publication.
export function standalone() {
  const rows = data.items.items
  if (!rows.every(item => valid.item(item))) throw new ApiError(503)
  const catalog: Catalog = {
    async items() { return rows as Item[] },
    async isPublished(id, version) { return rows.some(item => item.id === id && item.version === version) },
  }
  const runs = data.runs.items.map(checkedRun)
  const core: SyncAdapter = {
    async enqueueSync({ sourceId }) {
      const run: Run = {
        runId: randomUUID(), state: 'failed', ...(sourceId && { sourceId }),
        counts: { checked: 0, ready: 0, viewOnly: 0, hidden: 0, withdrawn: 0, rejected: 0 },
        issues: [{ file: 'config/policy.json', pointer: '', code: 'sync_adapter_unavailable' }],
      }
      runs.unshift(run)
      if (runs.length > 1000) runs.pop()
      return { runId: run.runId }
    },
    async listRuns({ sourceId, cursor, limit = 30 }) {
      const rows = runs.filter(run => !sourceId || run.sourceId === sourceId)
      const index = cursor ? rows.findIndex(row => row.runId === cursor) : 0
      if (index < 0) throw new ApiError(400)
      return { items: rows.slice(index, index + limit), nextCursor: rows[index + limit]?.runId ?? null }
    },
    async getRun(id) { return runs.find(row => row.runId === id) },
  }
  return { core, catalog }
}
