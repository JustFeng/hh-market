import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { settings } from '../config.ts'
import { readSnapshot, readTrust, verifyPointer } from '../index.ts'
import { jsonBytes, project, sha256 } from '../verify/inputs.ts'
import { parseIndex, type SourceIndex } from '../sources/source-index.ts'
import { closeServer } from '../sources/registry.ts'
import { git, ideas as configuredIdeas, pointer, read, sample, sandbox, sync } from './fixtures.ts'

// Legacy v1 sources can still use repository-relative indexes without a directory.
const { directory: _directory, ...ideas } = configuredIdeas
const catalog = 'catalog/items.json'
const weekly = 'items/weekly-report/market.json'
const updatedAt = '2026-01-02T00:00:00Z'
const entry = read(join(project, 'contracts/v1/fixtures/sources/ideas/weekly-report/market.json'))
const file = (path: string, bytes: Buffer) => ({ path, size: bytes.length, sha256: sha256(bytes) })

async function mirror(t: TestContext) {
  const calls: string[] = []
  const responses = new Map<string, Buffer | 'redirect'>()
  const server = createServer((req, res) => {
    const path = req.url!.replace(/^\/raw\/main\//, '')
    calls.push(path)
    const response = responses.get(path)
    if (response === 'redirect')
      return res.writeHead(302, { Location: 'https://example.org/elsewhere' }).end()
    if (!response) return res.writeHead(404).end()
    res.end(response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => closeServer(server))
  const address = server.address()
  assert(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  const source = { ...ideas, ref: 'main', indexPath: catalog, rawBaseUrl: origin + '/raw/{ref}' }
  function update(commit: string, title: string) {
    const items = ['weekly-report', 'other'].map((slug) => {
      const path = 'items/' + slug + '/market.json'
      const next = structuredClone(entry)
      next.slug = slug
      next.target.ideaId = slug
      if (slug === 'weekly-report') next.copy.en.title = title
      const bytes = jsonBytes(next)
      responses.set(path, bytes)
      return { slug, updatedAt, files: [file(path, bytes)] }
    })
    const index = { schemaVersion: 1 as const, commit, items }
    responses.set(catalog, jsonBytes(index))
    return index
  }
  return { source, responses, calls, update, origin }
}

test('loopback index sync pins identities and reuses verified entries across commits', async (t) => {
  const box = sandbox(t)
  const { source, responses, calls, update, origin } = await mirror(t)
  const engine = box.engine({ offline: false, sources: [source] })
  update('a'.repeat(40), 'First')
  const first = await sync(engine)
  assert.equal(first.state, 'passed')
  assert.equal(first.counts.ready, 2)
  assert.deepEqual(first.sources, [{
    sourceId: 'ideas', repo: source.repo, ref: 'refs/heads/main', transport: 'remote-index',
    commit: 'a'.repeat(40), indexUrl: origin + '/raw/main/' + catalog,
    indexSha256: sha256(responses.get(catalog)!),
  }])
  assert.deepEqual(calls.splice(0), [catalog, 'items/other/market.json', weekly])
  const renewed = await sync(engine)
  assert.equal(renewed.revision, first.revision)
  assert.deepEqual(calls.splice(0), [catalog])
  update('b'.repeat(40), 'Second')
  const next = await sync(engine, 'publish', 'ideas')
  assert.equal(next.state, 'passed')
  assert.equal(next.commit, 'b'.repeat(40))
  assert.notEqual(next.revision, first.revision)
  assert.deepEqual(calls.splice(0), [catalog, weekly])
  const active = pointer(engine)
  verifyPointer(active, await readTrust(engine.config))
  const { records } = await readSnapshot(engine.config.registry, active)
  assert.equal(records.get('idea/ideas/weekly-report')?.item.copy.en.title, 'Second')
  assert.equal(records.get('idea/ideas/other')?.item.source.commit, next.commit)
  assert.equal(records.get('idea/ideas/other')?.item.source.publicUrl, undefined)
  const rollback = await engine.enqueueRollback(first.revision!, 'restore')
  assert.equal((await engine.waitForRun(rollback.runId)).revision, first.revision)
  assert.equal((await sync(engine)).revision, next.revision)
})

test('failed index and file requests leave the signed pointer byte-for-byte intact', async (t) => {
  const box = sandbox(t)
  const { source, responses, calls, update } = await mirror(t)
  const engine = box.engine({ offline: false, sources: [source] })
  update('a'.repeat(40), 'First')
  assert.equal((await sync(engine)).state, 'passed')
  const path = join(engine.config.registry, 'current.json')
  const original = readFileSync(path)
  async function failed(code: string) {
    const run = await sync(engine)
    assert.equal(run.state, 'failed')
    assert.equal(run.issues[0]?.code, code)
    assert.deepEqual(readFileSync(path), original)
  }
  const index = update('b'.repeat(40), 'Second')
  responses.delete(weekly)
  await failed('source_unavailable')
  responses.set(weekly, 'redirect')
  await failed('source_redirect')
  responses.set(weekly, Buffer.alloc(index.items[0]!.files[0]!.size))
  await failed('source_digest_mismatch')
  responses.set(weekly, Buffer.alloc(65537))
  await failed('file_size')
  responses.delete(catalog)
  await failed('source_unavailable')
  calls.length = 0
  index.items[0]!.files[0]!.path = 'items/weekly-report/../private.json'
  responses.set(catalog, jsonBytes(index))
  await failed('invalid_source_entry')
  assert.deepEqual(calls, [catalog])
})

test('source configuration and index reject unsafe paths, credentials and excess bytes', () => {
  for (const rawBaseUrl of [
    'file:///tmp', 'http://example.org', 'http://127.0.0.2', 'https://user:secret@example.org',
    'https://{ref}.example.org',
    'https://example.org/?key=secret', 'https://example.org/#secret', 'https://example.org/../dir',
    'https://example.org/%2e%2e', 'https://example.org/a\\b', 'http://127.0.0.1.evil.example',
  ]) assert.throws(() => settings({ sources: [{ ...ideas, rawBaseUrl }] }), /invalid_source/)
  assert.doesNotThrow(() => settings({ sources: [{ ...ideas, rawBaseUrl: 'http://[::1]:8080/' }] }))
  assert.throws(() => settings({ sources: [{ ...ideas, indexPath: '../index.json' }] }))
  assert.throws(() => settings({ sources: [{ ...ideas, directory: '../themes' }] }))
  assert.doesNotThrow(() => settings({ sources: [{ ...ideas, directory: 'source/ideas.v1' }] }))
  const item = { slug: entry.slug, updatedAt, files: [file(weekly, jsonBytes(entry))] }
  const parse = (items: unknown[]) => parseIndex(jsonBytes({ schemaVersion: 1, items }), ideas)
  for (const path of [
    '/etc/passwd', 'items/other/market.json', 'items/weekly-report/payload.js',
    'items/weekly-report/%2fsecret.md', 'releases/clock.tgz', 'https://example.org/a.md',
  ]) assert.throws(() => parse([{ ...item, files: [...item.files, { ...item.files[0], path }] }]))
  assert.throws(() => parse([item, item]), /duplicate_slug/)
  assert.throws(() => parse([{ ...item, files: [...item.files, ...item.files] }]), /duplicate_path/)
  assert.throws(() => parse([{ ...item, url: 'https://example.org/' }]))
  assert.throws(() => parse([{ ...item, files: [{ ...item.files[0], size: 21 * 1024 * 1024 }] }]))
  const huge = Array.from({ length: 4 }, (_, n) => ({
    ...item.files[0], path: 'items/weekly-report/' + n + '.png', size: 20 * 1024 * 1024,
  }))
  assert.throws(() => parse([{ ...item, files: [...item.files, ...huge] }]), /source_too_large/)
  assert.throws(() => parseIndex(Buffer.alloc(2 * 1024 * 1024 + 1), ideas), /index_too_large/)
})

test('one catalog mirror supplies all four directory indexes at a shared pin', async t => {
  const box = sandbox(t)
  const repo = box.source('ideas')
  const pin = git(repo, 'rev-parse', 'main')
  const { source, responses, calls } = await mirror(t)
  const sources = sample.sources.map(s => ({
    ...s, rawBaseUrl: source.rawBaseUrl, ref: pin,
  }))
  for (const s of sources) {
    const base = '/raw/' + pin + '/' + s.directory + '/'
    const dir = join(repo, s.directory!)
    const index = read(join(dir, 'index.json'))
    responses.set(base + 'index.json', jsonBytes(index))
    for (const item of index.items) for (const file of item.files)
      responses.set(base + file.path, readFileSync(join(dir, file.path)))
  }
  const engine = box.engine({ sources, offline: false, sourcePaths: {} })
  const run = await sync(engine)
  assert.equal(run.state, 'passed')
  assert.equal(run.counts.ready, 6)
  assert.deepEqual(new Set(run.sources?.map(s => s.commit)), new Set([pin]))
  assert.deepEqual(calls.sort(), [...responses.keys()].sort())
  const active = pointer(engine)
  verifyPointer(active, await readTrust(engine.config))
  const { records } = await readSnapshot(engine.config.registry, active)
  for (const { item } of records.values()) {
    assert.equal(item.source.commit, pin)
    assert.equal(item.source.path, item.source.sourceId + '/items/' + item.slug + '/market.json')
  }
})

test('a static plugin mirror must match the approved archive and its inspected members', async (t) => {
  const box = sandbox(t)
  const repo = join(box.source('plugins'), 'plugins')
  const { source, responses, calls } = await mirror(t)
  const { directory, ...plugin } = sample.sources.find((s) => s.kind === 'plugin')!
  const engine = box.engine({
    sources: [{ ...plugin, rawBaseUrl: source.rawBaseUrl }],
    offline: false, sourcePaths: {},
  })
  const index: SourceIndex = read(join(repo, 'index.json'))
  const files = index.items[0]!.files
  for (const { path } of files) responses.set(path, readFileSync(join(repo, path)))
  responses.set('index.json', jsonBytes(index))
  const run = await sync(engine)
  assert.equal(run.state, 'passed')
  assert.equal(run.counts.ready, 1)
  assert.deepEqual(calls.sort(), ['index.json', ...files.map((f) => f.path)].sort())
  files.push(file('releases/another.tgz', Buffer.from('unrelated')))
  responses.set('index.json', jsonBytes(index))
  const extra = await sync(engine)
  assert.equal(extra.state, 'failed')
  assert.equal(extra.issues[0]?.code, 'invalid_package_index')
  assert.equal(pointer(engine).revision, run.revision)
  files.pop()
  const member = files.find((f) => f.path.endsWith('/dist/index.js'))!
  responses.delete(member.path)
  member.sha256 = '0'.repeat(64)
  responses.set('index.json', jsonBytes(index))
  const missing = await sync(engine)
  assert.equal(missing.state, 'failed')
  assert.equal(pointer(engine).revision, run.revision)
  function substitute(name: string) {
    const bytes = Buffer.from('changed')
    Object.assign(files.find((f) => f.path === name)!, file(name, bytes))
    responses.set(name, bytes)
    responses.set('index.json', jsonBytes(index))
  }
  substitute(member.path)
  assert.equal((await sync(engine, 'check')).issues[0]?.code, 'code_mismatch')
  substitute(sample.approvedBuilds[0]!.file)
  assert.equal((await sync(engine, 'check')).issues[0]?.code, 'integrity_mismatch')
})
