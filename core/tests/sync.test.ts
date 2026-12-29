import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { existsSync, readFileSync, symlinkSync, rmSync, renameSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { readSnapshot, readTrust, verifyPointer } from '../index.ts'
import { project, parseJson } from '../verify/inputs.ts'
import { sandbox, sync, ideas, sample, git, commit, read, put, pointer } from './fixtures.ts'

test('real Git inputs, dry run, SDK digests, immutable publication and scoped refresh', async (t) => {
  const box = sandbox(t)
  const repo = box.source('ideas')
  const draft = join(repo, 'ideas/items/reading-notes/market.json')
  const uncommitted = read(draft)
  uncommitted.copy.en.title = 'Local draft'
  put(draft, uncommitted)
  const e = box.engine()
  const check = await sync(e, 'check')
  assert.equal(check.state, 'passed')
  assert.deepEqual(check.counts, {
    checked: 6,
    ready: 6,
    viewOnly: 0,
    hidden: 0,
    withdrawn: 0,
    rejected: 0,
  })
  assert(!existsSync(join(box.home, 'public')))
  assert(!existsSync(join(box.home, 'keys')))
  const first = await sync(e)
  assert.equal(first.state, 'passed')
  assert.equal(first.governanceCommit, git(box.governanceRepo, 'rev-parse', 'HEAD'))
  const p = pointer(e)
  const trust = await readTrust(e.config)
  verifyPointer(p, trust)
  const { records } = await readSnapshot(e.config.registry, p)
  const item = records.get('idea/ideas/reading-notes')!.item
  assert.equal(item.copy.en.title, 'Reading notes')
  assert.equal(item.source.commit, git(repo, 'rev-parse', 'main'))
  assert.equal(new Set(first.sources?.map(s => s.commit)).size, 1)
  for (const { item } of records.values()) {
    const path = item.source.sourceId + '/items/' + item.slug + '/market.json'
    assert.equal(item.source.path, path)
    assert.equal(item.source.publicUrl, 'https://github.com/JustFeng/hh-market-catalog/blob/' +
      item.source.commit + '/' + path)
  }
  const fixtures = join(project, 'contracts/v1/fixtures/registry/v1')
  const known = await readSnapshot(fixtures, read(join(fixtures, 'current.json')))
  for (const { item } of records.values()) {
    const expected = known.records.get(item.id)!.item
    assert.deepEqual(item.data, expected.data)
  }
  const bytes = readFileSync(join(e.config.registry, 'snapshots', p.revision, 'manifest.json'))
  const renewed = await sync(e)
  assert.equal(renewed.revision, first.revision)
  assert.equal(pointer(e).sequence, 2)
  assert.deepEqual(await e.history(), [pointer(e)])
  const changed = commit(repo)
  const run = await sync(e, 'publish', 'ideas')
  assert.equal(run.commit, changed)
  assert.equal(run.counts.checked, 2)
  assert.equal(run.counts.ready, 6)
  assert.notEqual(run.revision, first.revision)
  const latest = await readSnapshot(e.config.registry, pointer(e))
  assert.equal(latest.records.get(item.id)!.item.copy.en.title, 'Local draft')
  assert.deepEqual(
    readFileSync(join(e.config.registry, 'snapshots', p.revision, 'manifest.json')),
    bytes,
  )
  assert.equal((await e.catalog.active())?.revision, run.revision)
  assert.equal(await e.catalog.isPublished(item.id, item.version), true)
  assert.equal((await e.catalog.items()).length, 6)
  const pinned = box.engine({
    home: join(box.root, 'pinned'),
    sourceRefs: { ideas: item.source.commit },
  })
  const older = await sync(pinned, 'publish', 'ideas')
  assert.equal(older.commit, item.source.commit)
})

test('malformed entries, invalid UTF-8 and links are isolated without trusting worktree files', async (t) => {
  const box = sandbox(t)
  const repo = box.source('ideas')
  const e = box.engine({ sources: [ideas] })
  await sync(e)
  const file = join(repo, 'ideas/items/weekly-report/market.json')
  const raw = read(file)
  put(file, { ...raw, copy: { en: raw.copy.en } })
  put(join(repo, 'ideas/items/repeated/market.json'), '{"slug":"two","\\u0073lug":"one"}')
  put(join(repo, 'ideas/items/not-text/market.json'), Buffer.from([255, 254]))
  put(join(repo, 'ideas/items/unsafe/market.json'), { ...raw, slug: 'unsafe' })
  symlinkSync('../weekly-report/market.json', join(repo, 'ideas/items/unsafe/link.md'))
  commit(repo)
  const report = await sync(e)
  assert.equal(report.state, 'partial')
  assert.equal(report.counts.rejected, 4)
  assert.deepEqual(
    new Set(report.issues.map((i) => i.code)),
    new Set(['invalid_source_entry', 'duplicate_key', 'invalid_utf8', 'unexpected_file']),
  )
  const state = await readSnapshot(e.config.registry, pointer(e))
  assert.equal(state.records.get('idea/ideas/weekly-report')!.availability, 'view-only')
  assert.equal(state.records.get('idea/ideas/reading-notes')!.availability, 'ready')
  const old = pointer(e)
  assert.equal((await sync(e, 'check')).state, 'partial')
  assert.deepEqual(pointer(e), old)
  assert.throws(
    () => parseJson(Buffer.from('{"nested":{"key":1,"key":2}}'), 'a.json'),
    /duplicate_key/,
  )
})

test('a second source cannot take an existing install target or reuse a source ID', async (t) => {
  const box = sandbox(t)
  box.source('ideas')
  const again = box.source('ideas', 'more')
  const extra = { ...ideas, sourceId: 'more', repo: 'Example/more' }
  assert.throws(() => box.engine({ sources: [ideas, ideas] }), /duplicate_source/)
  const e = box.engine({ sources: [ideas, extra] })
  const report = await sync(e)
  assert.equal(report.state, 'partial')
  assert.equal(report.issues[0]?.code, 'target_conflict')
  assert.equal(report.issues[0]?.id, 'idea/more/weekly-report')
  assert.equal(report.counts.ready, 3)
  const managed = (await e.catalog.items()).filter((i) => i.id.endsWith('weekly-report'))
  assert.equal(managed.filter((i) => i.review !== 'rejected').length, 1)
  assert.equal(managed.find((i) => i.id === 'idea/more/weekly-report')?.review, 'rejected')
  assert.equal(await e.catalog.isPublished('idea/more/weekly-report', '1.0.0'), false)
  const signed = await readSnapshot(e.config.registry, pointer(e))
  assert.deepEqual(
    [...signed.records.keys()].filter((id) => id.endsWith('weekly-report')),
    ['idea/ideas/weekly-report'],
  )
  renameSync(again, again + '-offline')
  const offline = await sync(e)
  assert.equal(offline.state, 'partial')
  assert.equal(offline.counts.viewOnly, 1)
  assert.equal(offline.counts.ready, 2)
  assert.equal(offline.counts.withdrawn, 0)
})

test('version drift is quarantined and removal is a tombstone, not an empty source on read failure', async (t) => {
  const box = sandbox(t)
  const repo = box.source('ideas')
  const e = box.engine({ sources: [ideas] })
  await sync(e)
  put(join(repo, 'ideas/items/reading-notes/en.md'), 'Changed without a new version')
  commit(repo)
  const stale = await sync(e)
  assert.equal(stale.issues[0]?.code, 'version_drift')
  assert.equal(stale.counts.withdrawn, 1)
  const path = join(repo, 'ideas/items/reading-notes/market.json')
  put(path, { ...read(path), version: '1.0.1' })
  rmSync(join(repo, 'ideas/items/weekly-report'), { recursive: true })
  commit(repo)
  const updated = await sync(e)
  assert.equal(updated.state, 'passed')
  assert.equal(updated.counts.ready, 1)
  const state = await readSnapshot(e.config.registry, pointer(e))
  assert(state.withdrawn.has('idea/ideas/weekly-report'))
  assert.equal(state.records.get('idea/ideas/reading-notes')!.item.version, '1.0.1')
})

test('one key means one durable operation, concurrent distinct runs serialize and pages stay stable', async (t) => {
  const box = sandbox(t)
  const e = box.engine({ sources: [ideas] })
  const input = { mode: 'publish' as const, idempotencyKey: 'same-key', sourceId: 'ideas' }
  const first = await Promise.all(Array.from({ length: 5 }, () => e.enqueueSync(input)))
  assert.equal(new Set(first.map((r) => r.runId)).size, 1)
  const id = first[0]!.runId
  await assert.rejects(e.enqueueSync({ ...input, mode: 'check' }), /conflict/)
  const other = await Promise.all(
    Array.from({ length: 3 }, () => e.enqueueSync({ ...input, idempotencyKey: randomUUID() })),
  )
  const reports = await Promise.all(other.map((t) => e.waitForRun(t.runId)))
  assert(reports.every((r) => r.state === 'passed'))
  assert.equal((await e.getRun(id))?.state, 'passed')
  assert.equal(pointer(e).sequence, 4)
  const again = box.engine({ sources: [ideas] })
  assert.equal((await again.enqueueSync(input)).runId, id)
  await again.idle()
  assert.equal(pointer(e).sequence, 4)
  const page = await e.listRuns({ sourceId: 'ideas', limit: 2 })
  assert.equal(page.items.length, 2)
  assert(page.nextCursor)
  await sync(e, 'check')
  const remaining = await e.listRuns({ sourceId: 'ideas', limit: 2, cursor: page.nextCursor })
  assert.equal(remaining.nextCursor, null)
  assert.equal(remaining.items.length, 2)
  assert.equal(new Set([...page.items, ...remaining.items].map((r) => r.runId)).size, 4)
  await assert.rejects(e.listRuns({ cursor: page.nextCursor }), /invalid_cursor/)
  await assert.rejects(e.listRuns({ limit: 101 }), /invalid_limit/)
  await assert.rejects(e.enqueueSync({ ...input, sourceId: 'no-such-source' }), /unknown_source/)
  assert.equal(await e.getRun(randomUUID()), undefined)
  assert(sample.sources.length === 4)
})
