import { readFileSync } from 'node:fs'
import { createSyncEngine } from '../../core/index.ts'
import { parseJson } from '../../core/verify/inputs.ts'
import { requireValue } from '../../core/model.ts'

// GitHub supplies event identity. Never accept a URL, command or commit from a dispatch.
const job = createSyncEngine()
try {
  const event = parseJson<Record<string, any>>(
    readFileSync(process.env.GITHUB_EVENT_PATH!),
    'event.json',
  )
  const input = event.client_payload
  const expectedId = Number(process.env.HH_MARKET_CATALOG_ID)
  requireValue(
    event.action === 'market-source' &&
      job.config.sources.every(s => s.repo === input.repo && s.ref === input.ref) &&
      process.env.GITHUB_RUN_ID &&
      expectedId > 0 && expectedId === input.repositoryId &&
      Number.isSafeInteger(input.repositoryId) &&
      Object.keys(input).sort().join(',') === 'ref,repo,repositoryId',
    'invalid_event',
  )
  const run = await job.enqueueSync({
    mode: 'check',
    idempotencyKey: 'dispatch-' + process.env.GITHUB_RUN_ID,
  })
  const report = await job.waitForRun(run.runId)
  console.log(JSON.stringify(report))
  if (report.state !== 'passed') process.exitCode = 1
} catch {
  console.error('Rejected market dispatch.')
  process.exitCode = 1
}
