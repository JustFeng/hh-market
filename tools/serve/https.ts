import { createServer, type ServerOptions } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { once } from 'node:events'
import { readFile, realpath, stat } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { isInside } from '../../core/config.ts'
import { requireValue } from '../../core/model.ts'
import { closeServer } from '../../core/sources/registry.ts'
import { filePattern } from '../../core/verify/inputs.ts'
import { mediaTypes } from '../../core/adapters/media.ts'

type Handler = (req: IncomingMessage, res: ServerResponse, path: string) => void | Promise<void>
const types: Record<string, string> = {
  ...mediaTypes,
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  woff2: 'font/woff2',
  md: 'text/plain; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
}

export async function serveFiles(res: ServerResponse, root: string, path: string) {
  const name = path.slice(1) + (path.endsWith('/') ? 'index.html' : '')
  const mime = types[extname(name).slice(1)]
  if (!filePattern.test(name) || !mime) {
    res.writeHead(404).end()
    return
  }
  try {
    const base = await realpath(root),
      file = await realpath(resolve(root, name))
    if (!isInside(base, file) || !(await stat(file)).isFile()) {
      res.writeHead(404).end()
      return
    }
    const bytes = await readFile(file)
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': bytes.length,
      'Cache-Control': /^\/registry\/v1\/(objects|snapshots)\//.test(path)
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    })
    res.end(bytes)
  } catch {
    res.writeHead(404).end()
  }
}

export async function listen(tls: ServerOptions, host: string, handler: Handler, hostname = host) {
  let authority = ''
  const server = createServer(tls, (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const path = req.url?.split('?')[0] ?? ''
    if (
      req.headers.host !== authority ||
      !path.startsWith('/') ||
      path.startsWith('//') ||
      path.includes('\\') ||
      path.includes('%') ||
      path.includes('#') ||
      path.split('/').includes('..')
    ) {
      res.writeHead(400).end()
      return
    }
    Promise.resolve()
      .then(() => handler(req, res, path))
      .catch(() => {
        if (!res.headersSent) res.writeHead(503)
        res.end()
      })
  })
  server.listen(0, host)
  await once(server, 'listening')
  const endpoint = server.address()
  requireValue(endpoint && typeof endpoint === 'object', 'listen_failed')
  authority = (hostname.includes(':') ? '[' + hostname + ']' : hostname) + ':' + endpoint.port
  return { origin: 'https://' + authority, close: () => closeServer(server) }
}
export function readOnly(req: IncomingMessage, res: ServerResponse) {
  if (req.method === 'GET' || req.method === 'HEAD') return true
  res.writeHead(405).end()
  return false
}
