import { catalogPage } from './catalog.js'

function check(ok) {
  if (!ok) throw new Error('integrity')
}

async function verified(url, digest, length, signal) {
  const res = await fetch(url, { credentials: 'omit', redirect: 'error', cache: 'no-cache', signal })
  if (!res.ok) throw new Error('failed')
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (length !== undefined) check(bytes.length === length)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  check(Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') === digest)
  return bytes
}

export async function openRegistry(site) {
  const base = site.basePath + 'registry/v1/'
  async function json(path, sha256, signal) {
    return JSON.parse(new TextDecoder().decode(await verified(base + path, sha256, undefined, signal)))
  }
  // The build pins the exact bytes of the verified Ed25519 pointer.
  const current = await json('current.json', site.pointerHash)
  const prefix = 'snapshots/' + current.revision + '/'
  const manifest = await json(prefix + 'manifest.json', current.manifestSha256)
  const load = ref => json(prefix + ref.path, ref.sha256)
  const [revocations, hidden] = await Promise.all([load(manifest.withdrawn), load(manifest.unlisted)])
  const withdrawn = new Set(revocations.items)
  const indexes = new Map()
  async function index(kind) {
    check(site.enabled.includes(kind))
    if (!indexes.has(kind)) {
      const ref = manifest.indexes.find(i => i.kind === kind)
      indexes.set(kind, load(ref).then(data => data.items))
    }
    return indexes.get(kind)
  }
  return {
    id: current.registryId,
    counts: Object.fromEntries(manifest.indexes.map(({ kind, count }) => [kind, count])),
    expiresAt: Date.parse(current.expiresAt),
    expired: () => (site.fixtureTime ?? Date.now()) >= Date.parse(current.expiresAt),
    async catalog(kind) {
      const cards = kind ? await index(kind) : (await Promise.all(site.enabled.map(index))).flat()
      return {
        tags: new Set(cards.flatMap(card => card.tags)),
        list: (params, locale) => catalogPage(cards, params, locale, site.platforms),
      }
    },
    async detail(kind, id, signal) {
      if (withdrawn.has(id)) return { notice: 'withdrawn' }
      const ref = hidden.items[id] ?? (await index(kind)).find(card => card.id === id)
      if (!ref) return { notice: 'missing' }
      const item = await json(prefix + ref.detailPath, ref.detailSha256, signal)
      check(item.id === id && (!ref.version || item.version === ref.version))
      return { item, availability: ref.availability }
    },
    bytes(ref, signal) {
      return verified(base + ref.path, ref.sha256, ref.bytes, signal)
    },
  }
}

export function reportDownload({ id, version }) {
  // Count only complete, verified transfers. A preview is never an installation.
  void fetch('/api/v1/stats/events', {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer',
    redirect: 'error', keepalive: true, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, version, event: 'download' }),
  }).catch(() => { /* Reporting is best effort and must not retry. */ })
}
