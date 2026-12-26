import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readJson, saveJson } from '../../core/files.ts'
import { marketHome } from '../../core/config.ts'
import { requireValue } from '../../core/model.ts'
import { layout } from '../serve/sites.ts'
import { type Command, type Control, readMessage, errorCode } from './control.ts'
import { startService } from './service.ts'

const instance = randomUUID()
const file = join(marketHome(), 'private', 'service.json')
let directory: string | undefined
let service: Awaited<ReturnType<typeof startService>> | undefined
let closing: Promise<void> | undefined

function close() {
  if (closing) return closing
  closing = (async () => {
    if (server.listening) server.close()
    try {
      await service?.close()
    } finally {
      if ((await readJson<Control>(file))?.instance === instance) await rm(file, { force: true })
      if (directory) await rm(directory, { recursive: true, force: true })
    }
  })()
  return closing
}
const server = createServer((socket) => {
  socket.on('error', () => socket.destroy())
  void (async () => {
    const req = await readMessage<Command & { instance: string }>(socket)
    requireValue(req.instance === instance && service && !closing, 'wrong_instance')
    let result: unknown
    if (req.action === 'stop') {
      await close()
      result = { stopped: true }
    } else {
      requireValue(req.action === 'start', 'invalid_command')
      result = await service.configure(layout(req.mode, req.layout))
    }
    socket.end(JSON.stringify({ ok: true, result }) + '\n')
  })().catch((error) => socket.end(JSON.stringify({ ok: false, error: errorCode(error) }) + '\n'))
})

try {
  requireValue(process.send, 'missing_parent')
  const options = layout(process.argv[2]!, process.argv[3]!)
  service = await startService(options)
  directory = await mkdtemp(join(tmpdir(), 'hh-demo-'))
  const socket =
    process.platform === 'win32' ? '\\\\.\\pipe\\market-' + instance : join(directory, 'control')
  server.listen(socket)
  await once(server, 'listening')
  await saveJson(file, { socket, instance })
  process.once('SIGTERM', () => void close())
  process.once('SIGINT', () => void close())
  process.send({ ok: true, result: service.describe() })
} catch (error) {
  await close()
  process.send?.({ ok: false, error: errorCode(error) })
  process.exitCode = 1
} finally {
  if (process.connected) process.disconnect()
}
