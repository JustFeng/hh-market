import assert from 'node:assert/strict'
import { createPublicKey, verify } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { canonicalize } from 'json-canonicalize'
import { checked, fixtures, read, registry, sha, validate, type Document } from './files.ts'

const vectors = read(resolve(fixtures, 'vectors.json'))
const commits = read(resolve(fixtures, 'commits.json'))
const key = createPublicKey(readFileSync(resolve(fixtures, vectors.publicKey)))
assert.equal(key.asymmetricKeyType, 'ed25519')

function verifyObject(file: Document) {
  assert.equal(file.path.split('/')[1].split('.')[0], file.sha256)
  const raw = checked(registry, file.path, file.sha256)
  assert.equal(raw.length, file.bytes)
  if (file.mediaType === 'application/json') JSON.parse(raw.toString('utf8'))
  if (file.mediaType === 'application/zip') assert.equal(raw.readUInt32BE(), 0x504b0304)
  if (file.mediaType === 'image/png') assert.equal(raw.readUInt32BE(), 0x89504e47)
}

function snapshot(pointer: Document) {
  const { revision, registryId } = pointer
  const base = resolve(registry, 'snapshots', revision)
  const manifest = JSON.parse(checked(base, 'manifest.json', pointer.manifestSha256).toString())
  validate('manifest', manifest)
  assert.equal(manifest.registryId, registryId)
  assert.equal(manifest.revision, revision)
  const entries = new Map<string, Document>()
  const items: Document[] = []
  function load(link: Document, type: string) {
    const file = JSON.parse(checked(base, link.path, link.sha256).toString())
    validate(type, file)
    assert.equal(file.revision, revision)
    return file
  }
  const withdrawn: string[] = load(manifest.withdrawn, 'manifest#/$defs/Withdrawn').items
  const hidden = load(manifest.unlisted, 'manifest#/$defs/Unlisted').items
  function add(id: string, card: Document, visibility: string) {
    assert(!entries.has(id) && !withdrawn.includes(id), id)
    const { detailPath, detailSha256, availability } = card
    assert.equal(detailPath, 'items/' + id + '.json')
    const item = JSON.parse(checked(base, detailPath, detailSha256).toString())
    validate('market-item', item)
    const { kind, source, slug, version, data } = item
    assert.equal(id, item.id)
    assert.equal(id, [kind, source.sourceId, slug].join('/'))
    assert.equal(source.commit, commits.sources[source.sourceId])
    assert.equal(source.path, 'items/' + slug + '/market.json')
    const dir = resolve(fixtures, 'sources', source.sourceId, slug)
    const entry = read(resolve(dir, 'market.json'))
    validate('source-entry', entry)
    for (const field of ['kind', 'slug', 'author', 'tags', 'copy', 'version', 'license']) {
      assert.deepEqual(item[field], entry[field], id + ' ' + field)
    }
    if (item.preview) verifyObject(item.preview.image)
    if (data.poster) verifyObject(data.poster)
    if (data.archive) verifyObject(data.archive)
    if (kind === 'idea') {
      assert.equal(data.mode, entry.target.mode)
      if (data.mode === 'registered') assert.deepEqual(data, entry.target)
    }
    if (kind === 'plugin') {
      const lock = read(resolve(dir, entry.target.lock))
      validate('source-entry#/$defs/ReleaseLock', lock)
      assert.equal(lock.tag, 'v' + version)
      assert.equal(lock.version, version)
      for (const field of ['name', 'integrity', 'pluginId', 'distTag', 'codeCommit']) {
        assert.equal(lock[field], data[field])
      }
      if (data.evidence === 'digest-only') assert.equal(availability, 'view-only')
    }
    if (visibility === 'normal') {
      for (const field of ['id', 'author', 'tags', 'updatedAt', 'version', 'pin']) {
        assert.deepEqual(card[field], item[field])
      }
      for (const locale of ['en', 'zh-CN']) {
        const { title, summary } = item.copy[locale]
        assert.deepEqual(card.copy[locale], { title, summary })
      }
      if (card.thumbnail) verifyObject(card.thumbnail)
    }
    items.push({ id, detailSha256, availability, visibility })
    entries.set(id, { item, availability, detailSha256 })
  }
  for (const id of withdrawn) assert(!existsSync(resolve(base, 'items/' + id + '.json')))
  for (const link of manifest.indexes) {
    const index = load(link, 'index')
    assert.equal(index.kind, link.kind)
    assert.equal(index.items.length, link.count)
    for (const card of index.items) add(card.id, card, 'normal')
  }
  for (const id of Object.keys(hidden)) add(id, hidden[id], 'hidden')
  items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  assert.deepEqual(withdrawn, [...withdrawn].sort())
  assert.equal(sha(canonicalize({ schemaVersion: 1, registryId, items, withdrawn })), revision)
  return { entries, withdrawn }
}

const cache = new Map<string, ReturnType<typeof snapshot>>()
function resolveCase(test: Document) {
  const current = read(resolve(fixtures, test.current))
  validate('current', current)
  const { signature, ...unsigned } = current
  const { registryId, keyId, revision, sequence, issuedAt, expiresAt, manifestSha256 } = current
  assert.equal(registryId, vectors.registryId)
  assert.equal(keyId, vectors.keyId)
  if (!verify(null, Buffer.from(canonicalize(unsigned)), key, Buffer.from(signature, 'base64'))) {
    return 'invalid_signature'
  }
  const now = Date.parse(vectors.now)
  assert(Date.parse(issuedAt) <= now && Date.parse(issuedAt) < Date.parse(expiresAt))
  if (Date.parse(expiresAt) <= now) return 'expired'
  if (sequence < test.minimumSequence) return 'rollback'
  const raw = readFileSync(resolve(registry, 'snapshots', revision, 'manifest.json'))
  if (sha(raw) !== manifestSha256) return 'integrity_mismatch'
  const state = cache.get(revision) ?? snapshot(current)
  cache.set(revision, state)
  const { kind, source, slug, version } = test.ref
  assert.equal(test.ref.registry, registryId)
  const id = [kind, source, slug].join('/')
  if (state.withdrawn.includes(id)) return 'withdrawn'
  const match = state.entries.get(id)
  if (!match) return 'not_found'
  if (match.item.version !== version) return 'version_mismatch'
  return match.availability === 'ready' ? 'ready' : 'view_only'
}

export function checkVectors() {
  const outcomes = new Set<string>()
  for (const test of vectors.tests) {
    const result = resolveCase(test)
    assert.equal(result, test.expected, test.name)
    outcomes.add(result)
  }
  for (const expected of [
    'ready',
    'expired',
    'invalid_signature',
    'integrity_mismatch',
    'rollback',
    'withdrawn',
    'view_only',
    'version_mismatch',
    'not_found',
  ]) {
    assert(outcomes.has(expected), expected)
  }
  const active = read(resolve(registry, 'current.json'))
  const snapshot = cache.get(active.revision)!
  assert.equal(snapshot.entries.size, 6)
  console.log(vectors.tests.length, 'signed catalog cases checked across', cache.size, 'snapshots')
  return { ...snapshot, revision: active.revision }
}
