import type { IncomingMessage, ServerResponse } from 'node:http'
import sources from '../../config/sources.json' with { type: 'json' }
import { configDir, sha256 } from '../auth/config.ts'
import { cookie, createSessions } from '../auth/sessions.ts'
import { eventLimiter, openStats } from '../stats/store.ts'
import { renderAdmin } from '../ui/pages.ts'
import { checkedRun, cursor, parseCursor, query, valid, type Catalog, type SyncAdapter } from './contracts.ts'
import { ApiError, requireInput } from './errors.ts'
import { governance } from './governance.ts'
import { body, contentType, fail, httpsOrigin, readKey, send } from './http.ts'
import { operations } from './operations.ts'

export type { Catalog, Item, Run, SyncAdapter } from './contracts.ts'
export { ApiError }

export interface AdminOptions {
  origin: string
  core: SyncAdapter
  catalog: Catalog
  governanceRepo: string
  directory?: string
  reportingOrigins?: string[]
  sourceIds?: string[]
  now?: () => number
}

export function createAdmin(options: AdminOptions) {
  const { catalog, core } = options
  const origin = httpsOrigin(options.origin)
  const reporting = (options.reportingOrigins ?? []).map(httpsOrigin)
  const sourceIds = options.sourceIds ?? sources.map(s => s.sourceId)
  if (!sourceIds.every(id => valid.source(id))) throw Error('Invalid source ID')
  const now = options.now ?? Date.now
  const directory = options.directory ?? configDir()
  const sessions = createSessions(directory, now)
  const stats = openStats(directory, now)
  const limitEvent = eventLimiter(now)
  const store = governance(options.governanceRepo, now)
  const once = operations()

  async function route(req: IncomingMessage, res: ServerResponse, publicOnly: boolean) {
    const method = req.method
    const raw = req.url ?? ''
    const headers = req.headers
    const source = sha256(req.socket.remoteAddress ?? '')
    const write = method !== 'GET'
    requireInput(raw.startsWith('/') && !raw.startsWith('//') && !/[\\#]/.test(raw))
    const url = new URL(raw, origin)
    const params = url.searchParams
    const path = url.pathname
    requireInput(raw.split('?')[0] === path && req.headersDistinct.host?.length === 1)
    for (const name of ['origin', 'content-type', 'x-csrf-token', 'if-match', 'idempotency-key']) {
      requireInput((req.headersDistinct[name]?.length ?? 0) <= 1)
    }
    if (method === 'POST' && path === '/api/v1/stats/events') {
      const allowed = publicOnly ? reporting : [origin, ...reporting]
      if (!allowed.some(o => o.host === headers.host) ||
          (headers.origin !== undefined && !allowed.some(o => o.origin === headers.origin))) {
        throw new ApiError(403)
      }
      limitEvent(source)
      requireInput(!params.size)
      const value = await body(req, 1024)
      requireInput(valid.event(value))
      if (!await catalog.isPublished(value.id, value.version)) throw new ApiError(404)
      stats.record(value)
      return send(res, 204)
    }
    if (publicOnly) throw new ApiError(404)
    if (headers.host !== origin.host || ((write || headers.origin !== undefined) && headers.origin !== origin.origin)) {
      throw new ApiError(403)
    }
    if (method === 'GET' && !path.startsWith('/api/')) {
      return renderAdmin(res, path, sourceIds)
    }
    const sessionPath = path === '/api/v1/session'
    if (method === 'POST' && sessionPath) {
      requireInput(!params.size)
      const value = await body(req, 1024)
      requireInput(typeof value.token === 'string' && Object.keys(value).length === 1)
      const session = sessions.login(source, value.token)
      res.setHeader('Set-Cookie', session.cookie)
      return send(res, 200, session.body)
    }
    const csrf = headers['x-csrf-token']
    const authorize = () => sessions.authorize(headers.cookie, write, typeof csrf === 'string' ? csrf : undefined)
    const session = authorize()
    if (write) {
      contentType(req)
      requireInput(!params.size)
    }
    if (sessionPath && method === 'GET') {
      requireInput(!params.size)
      return send(res, 200, session.body)
    }
    if (sessionPath && method === 'DELETE') {
      requireInput(!headers['transfer-encoding'] && Number(headers['content-length'] ?? 0) === 0)
      session.revoke()
      res.setHeader('Set-Cookie', cookie())
      return send(res, 204)
    }
    if (method === 'GET' && path === '/api/v1/stats/summary') {
      return send(res, 200, stats.summary(params))
    }
    if (method === 'POST' && path === '/api/v1/sync') {
      const key = readKey(req)
      const input = await body(req)
      requireInput(valid.sync(input))
      if (input.sourceId && !sourceIds.includes(input.sourceId)) throw new ApiError(404)
      authorize()
      const result = await once(key, [path, input.mode, input.sourceId], async () => {
        const { runId } = await core.enqueueSync({ ...input, idempotencyKey: key })
        if (!valid.uuid(runId)) throw new ApiError(503)
        return { runId }
      })
      return send(res, 202, result)
    }
    if (method === 'GET' && path === '/api/v1/runs') {
      const { sourceId, cursor, limit } = query(params, ['sourceId', 'cursor', 'limit'])
      const page = await core.listRuns({ ...(sourceId && { sourceId }), ...(cursor && { cursor }),
        limit: Number(limit ?? 30) })
      if (page.items.length > Number(limit ?? 30) ||
          !(page.nextCursor === null || (typeof page.nextCursor === 'string' && page.nextCursor))) {
        throw new ApiError(503)
      }
      return send(res, 200, { items: page.items.map(checkedRun), nextCursor: page.nextCursor })
    }
    if (method === 'GET' && path.startsWith('/api/v1/runs/')) {
      const id = path.slice('/api/v1/runs/'.length)
      requireInput(valid.uuid(id) && !params.size)
      const run = await core.getRun(id)
      if (!run) throw new ApiError(404)
      if (run.runId !== id) throw new ApiError(503)
      return send(res, 200, checkedRun(run))
    }
    if (method === 'GET' && path === '/api/v1/items') {
      const q = query(params, ['kind', 'sourceId', 'q', 'cursor', 'limit', 'page', 'pageSize'])
      const pageNumber = Number(q.page ?? 1)
      requireInput(!q.page || (/^\d+$/.test(q.page) && Number.isSafeInteger(pageNumber) && pageNumber > 0))
      const pageSize = Number(q.pageSize ?? q.limit ?? 30)
      requireInput(!q.pageSize || (/^\d+$/.test(q.pageSize) && pageSize >= 1 && pageSize <= 100))
      const filter = sha256(JSON.stringify(q.sourceId ? [q.kind, q.q, q.sourceId] : [q.kind, q.q]))
      const last = q.cursor ? parseCursor(q.cursor, filter, 2)[1]! : ''
      requireInput(!q.cursor || valid.id(last))
      const items = (await catalog.items()).filter(item =>
        (!q.kind || item.id.startsWith(q.kind + '/')) &&
        (!q.sourceId || item.id.split('/')[1] === q.sourceId) &&
        (!q.q || item.id.includes(q.q)))
        .sort((a, b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1)
      const total = items.length
      const start = q.cursor ? items.findIndex(item => item.id > last) : (pageNumber - 1) * pageSize
      const offset = start < 0 ? total : start
      const page = await store.page(items.slice(offset, offset + pageSize))
      const nextCursor = total > offset + pageSize ? cursor([filter, page.items.at(-1)!.id]) : null
      res.setHeader('X-Governance-Commit', page.commit)
      const active = await catalog.active?.()
      if (active && /^[0-9a-f]{64}$/.test(active.revision) && /^[0-9a-f]{40}$/.test(active.governanceCommit)) {
        res.setHeader('X-Active-Revision', active.revision)
        res.setHeader('X-Active-Governance', active.governanceCommit)
        res.setHeader('X-Active-Expires', new Date(active.expiresAt).toISOString())
      }
      // Keep the original closed response shape for v1 cursor clients.
      const info = q.page || q.pageSize
        ? { page: q.cursor ? Math.floor(offset / pageSize) + 1 : pageNumber, pageSize, total }
        : {}
      return send(res, 200, { items: page.items, nextCursor, ...info })
    }
    if (method === 'PUT' && path.startsWith('/api/v1/overrides/')) {
      const id = path.slice('/api/v1/overrides/'.length)
      const tag = headers['if-match']
      requireInput(valid.id(id) && tag && /^"[^"\r\n]+"$/.test(tag))
      const key = readKey(req)
      const input = await body(req)
      requireInput(valid.override(input))
      // The governance history can be public. Reject common private material before writing Git.
      requireInput(!/[@]|:\/\/|[a-z0-9_-]{40,}|\b(?:token|password|secret)\s*[:=]|\b\d{1,3}(?:\.\d{1,3}){3}\b/i.test(input.reason))
      authorize()
      const result = await once(key, [path, tag, input.visibility, input.pin, input.reason], async () => {
        const item = (await catalog.items()).find(value => value.id === id)
        if (!item) throw new ApiError(404)
        const sourceId = id.split('/')[1]!
        if (!sourceIds.includes(sourceId)) throw new ApiError(404)
        const change = await store.change(item, input, tag, key, authorize)
        authorize()
        const { runId } = await core.enqueueSync({ mode: 'publish', sourceId, idempotencyKey: key })
        if (!valid.uuid(runId)) throw new ApiError(503)
        return { ...change, runId }
      })
      res.setHeader('X-Governance-Commit', result.commit!)
      return send(res, 202, { runId: result.runId, etag: result.etag })
    }
    throw new ApiError(404)
  }

  const listener = (publicOnly: boolean) => (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    route(req, res, publicOnly).catch(error => {
      req.resume()
      fail(res, error)
    })
  }
  return { handle: listener(false), report: listener(true), close: stats.close }
}
