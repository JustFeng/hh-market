import { join } from 'node:path'
import { connect, type Socket } from 'node:net'
import { once } from 'node:events'
import { MarketError, requireValue, type Settings } from '../../core/model.ts'
import { readJson } from '../../core/files.ts'
import type { Layout } from '../serve/sites.ts'

export type Control = { socket: string; instance: string }
export type Command = ({ action: 'start' } & Layout) | { action: 'stop' }
export type Response = { ok: true; result: unknown } | { ok: false; error: string }
export const controlFile = (s: Settings) => join(s.privateDir, 'service.json')
export async function readMessage<T>(socket: Socket): Promise<T> {
  socket.setTimeout(30000, () => socket.destroy(new MarketError('control_timeout')))
  let frame = ''
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    frame += chunk.toString('utf8')
    requireValue(frame.length <= 32768, 'control_size')
    if (frame.endsWith('\n')) return JSON.parse(frame) as T
  }
  throw new MarketError('control_disconnected')
}

export async function command(settings: Settings, request: Command) {
  const known = await readJson<Control>(controlFile(settings))
  if (!known) return
  const socket = connect(known.socket)
  try {
    await once(socket, 'connect')
    socket.write(JSON.stringify({ ...request, instance: known.instance }) + '\n')
    return await readMessage<Response>(socket)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ECONNREFUSED' || code === 'ENOENT') return
    throw error
  } finally {
    socket.destroy()
  }
}
export function errorCode(error: unknown) {
  if (error instanceof MarketError) return error.code
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'EADDRINUSE') return 'address_in_use'
  if (code === 'ENOENT' || code === 'ERR_MODULE_NOT_FOUND') return 'missing_demo_dependency'
  return 'demo_operation_failed'
}
