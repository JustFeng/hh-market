import { networkInterfaces } from 'node:os'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import {
  type ApprovedBuild,
  type ReleaseLock,
  type Settings,
  MarketError,
  requireValue,
} from '../model.ts'
import { openSource, type SourceTree } from './tree.ts'
import { RemoteReadError } from './remote.ts'
import { maxTgz, inspectPackage } from '../verify/package.ts'
import { integrity, parseJson } from '../verify/inputs.ts'

export function loopback(family: 'IPv4' | 'IPv6' = 'IPv4') {
  const result = Object.values(networkInterfaces())
    .flat()
    .find((x) => x?.internal && x.family === family && !x.scopeid)
  requireValue(result, 'loopback_unavailable')
  return result.address
}
export function loopbackUrl(endpoint: string) {
  const url = new URL(endpoint)
  const allowed = Object.values(networkInterfaces())
    .flat()
    .some((x) => x?.internal && x.address === url.hostname.replace(/^\[|\]$/g, ''))
  requireValue(
    allowed &&
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash,
    'invalid_registry',
    'registry.json',
  )
  return url.origin
}

export const tarPath = (lock: ReleaseLock) =>
  '/' + lock.name + '/-/' + lock.name.split('/').at(-1) + '-' + lock.version + '.tgz'
type Release = { build: ApprovedBuild; bytes: Buffer; raw: Record<string, unknown> }

export async function fixture(tree: SourceTree, build: ApprovedBuild): Promise<Release> {
  let bytes: Buffer
  try {
    bytes = await tree.read(build.file, maxTgz)
  } catch (error) {
    if (error instanceof RemoteReadError) throw error
    throw new MarketError('missing_release', 'release.lock.json', '', true)
  }
  requireValue(
    integrity(bytes) === build.integrity,
    'integrity_mismatch',
    'release.lock.json',
    '/integrity',
    true,
  )
  const { raw } = await inspectPackage(bytes, build)
  return { build, bytes, raw }
}

export async function demoReleases(settings: Settings) {
  const releases: Release[] = []
  for (const build of settings.approvedBuilds) {
    const source = settings.sources.find((src) => src.sourceId === build.sourceId)
    requireValue(source?.adapter === 'git-npm', 'invalid_build')
    releases.push(await fixture(await openSource(settings, source), build))
  }
  return releases
}

export async function closeServer(server: Server) {
  if (!server.listening) return
  const closed = once(server, 'close')
  server.close()
  server.closeAllConnections()
  await closed
}

export async function startRegistry(releases: Release[], port = 0) {
  const host = loopback()
  const routes = new Map<string, Buffer | object>()
  let authority = ''
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (req.headers.host !== authority || !req.url?.startsWith('/') || req.url.startsWith('//'))
      return res.writeHead(400).end()
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
    let path
    try {
      path = decodeURIComponent(req.url.split('?')[0]!)
    } catch {
      return res.writeHead(400).end()
    }
    const data = routes.get(path)
    if (!data) return res.writeHead(404).end()
    const archive = Buffer.isBuffer(data)
    const bytes = archive ? data : Buffer.from(JSON.stringify(data))
    res.writeHead(200, {
      'Content-Type': archive ? 'application/octet-stream' : 'application/json',
      'Content-Length': bytes.length,
    })
    res.end(req.method === 'GET' ? bytes : undefined)
  })
  server.listen(port, host)
  await once(server, 'listening')
  const address = server.address()
  requireValue(address && typeof address === 'object', 'registry_unavailable')
  authority = host + ':' + address.port
  const url = 'http://' + authority
  const all = new Map<
    string,
    { name: string; versions: Record<string, unknown>; 'dist-tags': Record<string, string> }
  >()
  for (const { build, bytes, raw } of releases) {
    const { name, version, distTag, integrity } = build
    const meta = { ...raw, dist: { integrity, tarball: url + tarPath(build) } }
    const pack = all.get(name) ?? { name, versions: {}, 'dist-tags': {} }
    pack.versions[version] = meta
    pack['dist-tags'][distTag] = version
    all.set(name, pack)
    routes.set('/' + name, pack)
    routes.set('/' + name + '/' + version, meta)
    routes.set('/' + name + '/' + distTag, meta)
    routes.set(tarPath(build), bytes)
  }
  routes.set('/-/ping', {})
  return { url, close: () => closeServer(server) }
}

async function bounded(url: string, max: number) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel()
        if (response.status === 404)
          throw new MarketError('release_withdrawn', 'release.lock.json', '', true)
        if (response.status >= 300 && response.status < 400)
          throw new MarketError('registry_redirect', 'release.lock.json', '', true)
        if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
          const seconds = Number(response.headers.get('retry-after') ?? 0)
          if (Number.isFinite(seconds) && seconds <= 2) {
            await delay(Math.max(200, seconds * 1000))
            continue
          }
        }
        throw new MarketError('registry_unavailable', 'release.lock.json')
      }
      if (Number(response.headers.get('content-length')) > max) {
        await response.body.cancel()
        throw new MarketError('registry_oversize', 'release.lock.json', '', true)
      }
      const chunks: Buffer[] = []
      let n = 0
      for await (const part of response.body) {
        n += part.length
        requireValue(n <= max, 'registry_oversize', 'release.lock.json', '', true)
        chunks.push(Buffer.from(part))
      }
      return Buffer.concat(chunks)
    } catch (error) {
      if (error instanceof MarketError) throw error
      if (attempt > 0) throw new MarketError('registry_unavailable', 'release.lock.json')
      await delay(150)
    }
  }
}

export async function downloadRelease(endpoint: string, lock: ReleaseLock) {
  const url = loopbackUrl(endpoint)
  const path = '/' + lock.name.replace('/', '%2f')
  const response = await bounded(url + path, 1024 * 1024)
  const manifest = parseJson<Record<string, any>>(response, 'release.lock.json')
  const meta = manifest.versions?.[lock.version]
  requireValue(
    manifest.name === lock.name && meta?.version === lock.version && meta?.name === lock.name,
    'version_mismatch',
    'release.lock.json',
    '/version',
    true,
  )
  const tarball = url + tarPath(lock)
  requireValue(meta.dist?.tarball === tarball, 'invalid_tarball', 'release.lock.json', '', true)
  requireValue(
    meta.dist.integrity === lock.integrity,
    'integrity_mismatch',
    'release.lock.json',
    '/integrity',
    true,
  )
  const bytes = await bounded(tarball, maxTgz)
  requireValue(
    integrity(bytes) === lock.integrity,
    'integrity_mismatch',
    'release.lock.json',
    '/integrity',
    true,
  )
  return { bytes, tagged: manifest['dist-tags']?.[lock.distTag] === lock.version, meta }
}
