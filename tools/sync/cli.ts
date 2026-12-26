import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { createSyncEngine, MarketError } from '../../core/index.ts'
import { requireValue } from '../../core/model.ts'

async function main() {
  const { values } = parseArgs({
    strict: true,
    options: {
      mode: { type: 'string' },
      source: { type: 'string' },
      revision: { type: 'string' },
      'idempotency-key': { type: 'string' },
      history: { type: 'boolean' },
    },
  })
  const engine = createSyncEngine()
  if (values.history) {
    requireValue(Object.keys(values).length === 1, 'invalid_request')
    console.log(JSON.stringify(await engine.history(), null, 2))
    return
  }
  const key = values['idempotency-key'] ?? randomUUID()
  const { mode, source, revision } = values
  let ticket
  if (revision !== undefined) {
    requireValue(!source && !mode, 'invalid_request')
    ticket = await engine.enqueueRollback(revision, key)
  } else {
    requireValue(mode === 'check' || mode === 'publish', 'invalid_mode')
    ticket = await engine.enqueueSync({
      mode,
      idempotencyKey: key,
      ...(source !== undefined && { sourceId: source }),
    })
  }
  const run = await engine.waitForRun(ticket.runId)
  console.log(JSON.stringify(run, null, 2))
  if (run.state !== 'passed') process.exitCode = run.state === 'partial' ? 2 : 1
}
main().catch((error) => {
  console.error(
    error instanceof MarketError ? error.code : 'Invalid arguments or unavailable market state.',
  )
  process.exitCode = 1
})
