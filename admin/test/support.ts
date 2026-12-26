import { loopback } from '../api/http.ts'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { configDir, privateDir, secret, sha256 } from '../auth/config.ts'
import { createAdmin, type Catalog, type SyncAdapter } from '../api/index.ts'
import { standalone } from '../api/standalone.ts'

const address = loopback()

export function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'market-admin-'))
  const directory = privateDir(join(root, 'hh-market'))
  if (directory === configDir()) throw Error('Tests require isolation')
  const governanceRepo = join(root, 'git')
  execFileSync('git', ['init', '-q', '--bare', '--initial-branch=governance', governanceRepo])
  const git = (...args: string[]) => execFileSync('git', ['-C', governanceRepo,
    '-c', 'user.name=Demo', '-c', 'user.email=demo', ...args], { encoding: 'utf8', input: '' }).trim()
  const initial = git('commit-tree', git('mktree'), '-m', 'Initialize governance')
  git('update-ref', 'refs/heads/governance', initial)
  const cert = join(root, 'cert.pem')
  const key = join(root, 'server.key')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=example.org', '-addext', 'subjectAltName=DNS:example.org,IP:' + address, '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const token = secret()
  writeFileSync(join(directory, 'admin.json'), JSON.stringify({ version: 1, sha256: sha256(token) }), { mode: 0o600 })
  const tls = { cert: readFileSync(cert), key: readFileSync(key) }
  return { root, directory, governanceRepo, token, tls, git, cleanup: () => rmSync(root, { recursive: true }) }
}

export type Sandbox = ReturnType<typeof sandbox>
type Options = { now?: () => number; core?: SyncAdapter; catalog?: Catalog }

export async function launch(box: Sandbox, options: Options = {}) {
  const server = createServer(box.tls)
  server.listen(0, address)
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const origin = 'https://' + address + ':' + port
  const { directory, governanceRepo } = box
  const admin = createAdmin({ origin, directory, governanceRepo, ...standalone(), ...options,
    reportingOrigins: ['https://market.example.org'] })
  server.on('request', (req, res) => {
    if (req.headers.host === 'market.example.org') admin.report(req, res)
    else admin.handle(req, res)
  })

  function call(method: string, path: string, data?: unknown, headers: Record<string, string> = {}) {
    const bytes = typeof data === 'string' ? data : JSON.stringify(data)
    return new Promise<{ status: number; headers: import('node:http').IncomingHttpHeaders; body: any }>((resolve, reject) => {
      const req = request({
        hostname: address, servername: 'example.org', port, method, path: path.startsWith('/') ? path : '/api/v1/' + path, ca: box.tls.cert,
        headers: {
          ...(method !== 'GET' && { origin, 'content-type': 'application/json' }),
          ...(bytes && { 'content-length': Buffer.byteLength(bytes) }), ...headers,
        },
      }, res => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { text += chunk })
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers,
          body: text && res.headers['content-type']?.startsWith('application/json') ? JSON.parse(text) : text }))
      })
      req.on('error', reject)
      req.end(bytes)
    })
  }
  async function login(token = box.token) {
    const login = await call('POST', 'session', { token })
    if (login.status !== 200) throw Error('Login failed')
    return { cookie: login.headers['set-cookie']![0]!.split(';')[0]!, 'x-csrf-token': login.body.csrfToken as string }
  }
  async function close() {
    server.close()
    server.closeAllConnections()
    await once(server, 'close')
    admin.close()
  }
  return { origin, call, login, close }
}
