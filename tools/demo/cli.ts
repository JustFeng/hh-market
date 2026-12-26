import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { createSyncEngine, MarketError } from '../../core/index.ts'
import { requireValue } from '../../core/model.ts'
import { locked } from '../../core/queue.ts'
import { layout, type Layout } from '../serve/sites.ts'
import { command, errorCode, type Response } from './control.ts'
import { prepare } from './prepare.ts'

async function launch(options: Layout) {
  const file = fileURLToPath(new URL('./worker.ts', import.meta.url))
  const child = spawn(
    process.execPath,
    ['--experimental-strip-types', file, options.mode, options.layout],
    {
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    },
  )
  const response = await new Promise<Response>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new MarketError('startup_timeout'))
    }, 90000)
    child.once('message', (message) => {
      clearTimeout(timeout)
      resolve(message as Response)
    })
    child.once('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    child.once('exit', () => {
      clearTimeout(timeout)
      reject(new MarketError('startup_failed'))
    })
  })
  child.unref()
  return response
}

async function main() {
  const action = process.argv[2]
  const engine = createSyncEngine()
  const response = await locked(engine.config, 'demo', async (): Promise<Response> => {
    if (action === 'prepare') {
      requireValue(process.argv.length === 3, 'invalid_request')
      return { ok: true, result: await prepare(engine) }
    }
    if (action === 'stop') {
      requireValue(process.argv.length === 3, 'invalid_request')
      return (await command(engine.config, { action })) ?? { ok: true, result: { stopped: false } }
    }
    requireValue(action === 'start', 'invalid_request')
    const { values } = parseArgs({
      args: process.argv.slice(3),
      strict: true,
      options: { mode: { type: 'string' }, layout: { type: 'string' } },
    })
    const options = layout(
      values.mode ?? process.env.PORTAL_MODE ?? 'hub',
      values.layout ?? 'unified',
    )
    return (await command(engine.config, { action, ...options })) ?? launch(options)
  })
  if (!response.ok) throw new MarketError(response.error)
  console.log(JSON.stringify(response.result, null, 2))
}
main().catch((error) => {
  console.error('Market demo:', errorCode(error))
  process.exitCode = 1
})
