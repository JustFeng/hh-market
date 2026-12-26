import { readFileSync } from 'node:fs'
import { createSyncEngine } from '../../core/index.ts'
import { parseJson, project } from '../../core/verify/inputs.ts'
import { join } from 'node:path'
import { requireValue } from '../../core/model.ts'

// GitHub supplies event identity. Never accept a URL, command or commit from a dispatch.
const job = createSyncEngine()
try {
  const event = parseJson<Record<string, any>>(
    readFileSync(process.env.GITHUB_EVENT_PATH!),
    'event.json',
  )
  const source = job.config.sources.find((s) => s.repo === event.client_payload?.repo)
  const input = event.client_payload
  const allowed = parseJson<Record<string, number>>(
    readFileSync(join(project, 'config/events.json')),
    'events.json',
  )
  requireValue(
    event.action === 'market-source' &&
      source &&
      input.ref === source.ref &&
      process.env.GITHUB_RUN_ID &&
      allowed[source.repo] === input.repositoryId &&
      Number.isSafeInteger(input.repositoryId) &&
      Object.keys(input).sort().join(',') === 'ref,repo,repositoryId',
    'invalid_event',
  )
  const run = await job.enqueueSync({
    sourceId: source.sourceId,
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
