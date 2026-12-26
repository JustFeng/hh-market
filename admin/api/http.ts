import { networkInterfaces } from 'node:os'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ApiError, requireInput } from './errors.ts'

export function fail(res: ServerResponse, error: unknown) {
  const failure = error instanceof ApiError ? error : new ApiError(503)
  if (failure.retryAfter) res.setHeader('Retry-After', failure.retryAfter)
  send(res, failure.status, { error: { code: failure.message, requestId: randomUUID() } })
}

export function send(res: ServerResponse, status: number, value?: unknown) {
  res.statusCode = status
  if (value !== undefined) res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(value))
}

export function contentType(req: IncomingMessage) {
  requireInput(!req.headers['content-encoding'] &&
    /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? ''))
}

// All v1 inputs are flat objects. Count the decoded member names before accepting JSON.parse's projection.
export async function body(req: IncomingMessage, limit = 4096): Promise<Record<string, unknown>> {
  contentType(req)
  requireInput(Number(req.headers['content-length'] ?? 0) <= limit)
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    requireInput(length <= limit)
    chunks.push(chunk)
  }
  try {
    const bytes = Buffer.concat(chunks)
    requireInput(!bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])))
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const value = JSON.parse(text)
    requireInput(value && typeof value === 'object' && !Array.isArray(value))
    const keys = [...text.matchAll(/"(?:\\.|[^"\\])*"\s*:/g)]
    requireInput(keys.length === Object.keys(value).length)
    return value
  } catch {
    throw new ApiError(400)
  }
}

export function readKey(req: IncomingMessage) {
  const key = req.headers['idempotency-key']
  requireInput(typeof key === 'string' && /^[!-~]+$/.test(key))
  return key
}

export function httpsOrigin(value: string) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.origin !== value) throw Error('Expected an HTTPS origin')
  return url
}

// The fixture runner and HTTPS tests bind only to the operating system loopback.
export function loopback() {
  for (const interfaces of Object.values(networkInterfaces())) {
    for (const { internal, family, address } of interfaces ?? []) {
      if (internal && family === 'IPv4') return address
    }
  }
  throw Error('A loopback interface is required')
}
