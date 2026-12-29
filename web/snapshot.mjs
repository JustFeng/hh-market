import assert from 'node:assert/strict'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import formats from 'ajv-formats'
import { canonicalize } from 'json-canonicalize'
import { appLink, kinds } from './portal/routes.js'

const contracts = resolve(import.meta.dirname, '../contracts/v1')
const fixtures = resolve(contracts, 'fixtures')
const ajv = new Ajv2020({ strict: true })
formats(ajv)
for (const name of ['current', 'manifest', 'index', 'market-item']) {
  const file = name + '.schema.json'
  ajv.addSchema(JSON.parse(readFileSync(resolve(contracts, file))), file)
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function parse(bytes, schema) {
  const raw = decoder.decode(bytes)
  let keys = 0
  const data = JSON.parse(raw, (_, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) keys += Object.keys(value).length
    return value
  })
  // Count key tokens before JSON.parse coalesces duplicate members.
  const tokens = raw.match(/"(?:[^"\\]|\\.)*"\s*:?/g) ?? []
  assert.equal(keys, tokens.filter(t => t.endsWith(':')).length, 'Duplicate JSON key')
  assert(ajv.validate(schema, data), ajv.errorsText())
  return data
}

export function inputs(env) {
  if (!env.REGISTRY_ROOT) {
    const vectors = JSON.parse(readFileSync(resolve(fixtures, 'vectors.json')))
    return {
      root: resolve(fixtures, 'registry/v1'), registryId: vectors.registryId, keyId: vectors.keyId,
      key: readFileSync(resolve(fixtures, 'demo-public.pem')), now: Date.parse(vectors.now),
      minimum: 42,
    }
  }
  return {
    root: env.REGISTRY_ROOT, registryId: env.REGISTRY_ID, keyId: env.REGISTRY_KEY_ID,
    key: readFileSync(env.REGISTRY_PUBLIC_KEY), minimum: Number(env.REGISTRY_MIN_SEQUENCE),
  }
}

// Validate the publication before writing any of it. Only enabled shards and their
// resources are mirrored. The signed manifest and both status files stay intact.
export function readSnapshot(trust, enabled, emit) {
  const root = realpathSync(trust.root)
  function read(path, sha256) {
    const file = realpathSync(resolve(root, path))
    assert(file.startsWith(root + sep), 'Resource escaped the registry')
    const bytes = readFileSync(file)
    if (sha256) assert.equal(hash(bytes), sha256, path)
    emit('registry/v1/' + path, bytes)
    return bytes
  }

  const raw = read('current.json')
  const { signature, ...pointer } = parse(raw, 'current.schema.json')
  const { registryId, revision, keyId, sequence, issuedAt, expiresAt } = pointer
  assert.equal(registryId, trust.registryId)
  assert.equal(keyId, trust.keyId)
  const key = createPublicKey(trust.key)
  assert.equal(key.asymmetricKeyType, 'ed25519')
  assert(verify(null, Buffer.from(canonicalize(pointer)), key, Buffer.from(signature, 'base64')),
    'Invalid signature')
  const now = trust.now ?? Date.now()
  assert(Number.isSafeInteger(trust.minimum) && trust.minimum >= 1 && sequence >= trust.minimum,
    'Missing sequence floor or stale sequence')
  assert(Date.parse(issuedAt) <= now && now < Date.parse(expiresAt), 'Publication outside validity window')
  const base = 'snapshots/' + revision + '/'
  function linked(ref, schema) {
    const data = parse(read(base + ref.path, ref.sha256), schema)
    assert.equal(data.revision, revision)
    return data
  }
  const manifest = linked({ path: 'manifest.json', sha256: pointer.manifestSha256 }, 'manifest.schema.json')
  assert.equal(manifest.registryId, registryId)
  const withdrawn = linked(manifest.withdrawn, 'manifest.schema.json#/$defs/Withdrawn').items
  const hidden = linked(manifest.unlisted, 'manifest.schema.json#/$defs/Unlisted').items
  assert.deepEqual(withdrawn, [...new Set(withdrawn)].sort())
  const ids = new Set(withdrawn.filter(id => enabled.includes(id.split('/')[0])))
  const items = []
  const platforms = {}
  const cards = []
  const seen = new Map()

  function object(ref) {
    if (!ref) return
    assert.equal(ref.path.split(/[/.]/)[1], ref.sha256)
    if (seen.has(ref.path)) {
      assert.deepEqual(seen.get(ref.path), ref, 'Conflicting object metadata')
      return
    }
    const bytes = read(ref.path, ref.sha256)
    assert.equal(bytes.length, ref.bytes)
    const magic = {
      'image/png': '89504e470d0a1a0a', 'image/jpeg': 'ffd8ff', 'image/gif': '47494638',
      'image/webp': '52494646', 'application/zip': '504b0304',
    }
    if (ref.mediaType === 'application/json') JSON.parse(decoder.decode(bytes))
    else assert(bytes.subarray(0, 8).toString('hex').startsWith(magic[ref.mediaType]))
    if (ref.mediaType === 'image/webp') assert.equal(bytes.toString('ascii', 8, 12), 'WEBP')
    seen.set(ref.path, ref)
  }

  function detail(id, card, visibility) {
    assert(!ids.has(id), 'Duplicate or withdrawn item')
    ids.add(id)
    const { detailPath, detailSha256, availability } = card
    assert.equal(detailPath, 'items/' + id + '.json')
    const item = parse(read(base + detailPath, detailSha256), 'market-item.schema.json')
    assert.equal(item.id, id)
    assert.equal(id, [item.kind, item.source.sourceId, item.slug].join('/'))
    assert(item.source.path.endsWith('/' + item.slug + '/market.json'))
    appLink(registryId, item)
    if (visibility === 'normal') {
      for (const field of ['version', 'author', 'updatedAt', 'tags', 'pin']) {
        assert.deepEqual(card[field], item[field], field)
      }
      for (const lang of ['en', 'zh-CN']) {
        const { title, summary } = item.copy[lang]
        assert.deepEqual(card.copy[lang], { title, summary })
      }
      if (item.data.os) platforms[id] = item.data.os
      object(card.thumbnail)
    }
    if (item.data.evidence === 'digest-only') assert.equal(availability, 'view-only')
    object(item.preview?.image)
    object(item.data.poster)
    object(item.data.archive)
    items.push({ id, detailSha256, availability, visibility })
  }
  for (const ref of manifest.indexes) {
    if (!enabled.includes(ref.kind)) continue
    const index = linked(ref, 'index.schema.json')
    assert.equal(index.kind, ref.kind)
    assert.equal(index.items.length, ref.count)
    for (const card of index.items) {
      assert(card.id.startsWith(index.kind + '/'))
      detail(card.id, card, 'normal')
      cards.push(card)
    }
  }
  for (const [id, card] of Object.entries(hidden)) {
    if (enabled.includes(id.split('/')[0])) detail(id, card, 'hidden')
  }
  if (enabled.length === kinds.length) {
    items.sort((a, b) => a.id < b.id ? -1 : 1)
    assert.equal(hash(canonicalize({ schemaVersion: 1, registryId, items, withdrawn })), revision)
  }
  return { ids, cards, pointerHash: hash(raw), sequence, platforms, fixtureTime: trust.now }
}
