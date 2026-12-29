import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID, createPublicKey } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { readSnapshot, verifyPointer, readTrust } from '../index.ts'
import { project } from '../verify/inputs.ts'
import { sandbox, sync, read, put, ideas, pointer, commit } from './fixtures.ts'

const id = 'idea/ideas/weekly-report'
const draft = 'idea/ideas/reading-notes'

test('pin, hide, direct lookup, withdrawal, rollback with current rules and explicit recovery', async (t) => {
  const box = sandbox(t)
  const e = box.engine({ sources: [ideas] })
  const first = await sync(e)
  assert(first.revision)
  box.override(id, 'normal', 1)
  const pinned = await sync(e)
  const path = (revision: string | undefined) => join(e.config.registry, 'snapshots', revision!)
  assert.equal(read(join(path(pinned.revision), 'idea/index.json')).items[0].id, id)
  box.override(id, 'hidden', 1)
  const hidden = await sync(e)
  assert.equal(hidden.counts.hidden, 1)
  assert.equal(read(join(path(hidden.revision), 'idea/index.json')).items.length, 1)
  assert(read(join(path(hidden.revision), 'unlisted.json')).items[id])
  assert.equal(read(join(path(hidden.revision), 'items', id + '.json')).pin, undefined)
  assert.equal(await e.catalog.isPublished(id, '1.0.0'), true)
  box.override(id, 'withdrawn', 1)
  const control = box.override(draft, 'hidden', 2)
  const tombstone = await sync(e)
  assert.equal(tombstone.governanceCommit, control)
  assert.equal(tombstone.counts.withdrawn, 1)
  assert.equal(tombstone.counts.ready, 0)
  assert.equal(await e.catalog.isPublished(id, '1.0.0'), false)
  assert.equal((await e.catalog.items()).find((r) => r.id === id)?.visibility, 'withdrawn')
  const current = pointer(e)
  const next = await e.enqueueRollback(first.revision, randomUUID())
  const rolled = await e.waitForRun(next.runId)
  assert.equal(rolled.state, 'passed')
  assert.equal(pointer(e).sequence, current.sequence + 1)
  assert.equal(rolled.governanceCommit, control)
  const result = await readSnapshot(e.config.registry, pointer(e))
  assert(result.withdrawn.has(id))
  assert(!existsSync(join(path(rolled.revision), 'items', id + '.json')))
  assert.equal(result.records.get(draft)!.visibility, 'hidden')
  box.override(id, 'normal')
  assert.equal((await sync(e)).counts.ready, 1)
  assert.equal(await e.catalog.isPublished(id, '1.0.0'), true)
})

test('rollback selects a prior healthy revision with a higher sequence and only ten choices', async (t) => {
  const box = sandbox(t)
  const repo = box.source('ideas')
  const engine = box.engine({ sources: [ideas] })
  const first = await sync(engine)
  const file = join(repo, 'ideas/items/weekly-report/market.json')
  const entry = read(file)
  entry.copy.en.title = 'Revised report'
  put(file, entry)
  commit(repo)
  const second = await sync(engine)
  assert.notEqual(second.revision, first.revision)
  const ticket = await engine.enqueueRollback(first.revision!, randomUUID())
  const prior = await engine.waitForRun(ticket.runId)
  assert.equal(prior.revision, first.revision)
  assert.equal(pointer(engine).sequence, 3)
  for (let i = 1; i <= 10; i++) {
    box.override(id, 'normal', i)
    const run = await sync(engine)
    assert.equal(run.state, 'passed')
  }
  const history = await engine.history()
  assert.equal(history.length, 10)
  assert(!history.some((p) => p.revision === first.revision))
  const active = pointer(engine)
  const old = await engine.enqueueRollback(first.revision!, randomUUID())
  const failed = await engine.waitForRun(old.runId)
  assert.equal(failed.issues[0]?.code, 'unknown_revision')
  assert.deepEqual(pointer(engine), active)
  await engine.idle()
})

test('tampering or unreadable governance stops publication without switching the pointer', async (t) => {
  const box = sandbox(t)
  const e = box.engine({ sources: [ideas] })
  await sync(e)
  const original = pointer(e)
  const file = join(e.config.registry, 'current.json')
  const tampered = { ...original, sequence: original.sequence + 1 }
  put(file, tampered)
  const invalid = await sync(e)
  assert.equal(invalid.state, 'failed')
  assert.equal(invalid.issues[0]?.code, 'invalid_signature')
  assert.deepEqual(pointer(e), tampered)
  put(file, original)
  const misplaced = join(box.governanceRepo, 'overrides', id + '.json')
  box.override(id, 'hidden')
  put(misplaced, { ...read(misplaced), id: draft })
  commit(box.governanceRepo)
  const badRule = await sync(e)
  assert.equal(badRule.state, 'failed')
  assert.equal(badRule.issues[0]?.code, 'invalid_override')
  assert.deepEqual(pointer(e), original)
  rmSync(misplaced)
  commit(box.governanceRepo)
  await sync(e)
  put(file, original)
  assert.equal((await sync(e)).issues[0]?.code, 'rollback')
  rmSync(file)
  assert.equal((await sync(e)).issues[0]?.code, 'missing_pointer')
})

test('recheck immutable files before publish and fail closed after a corrupt index', async (t) => {
  const box = sandbox(t)
  const e = box.engine({ sources: [ideas] })
  const run = await sync(e)
  const initial = pointer(e)
  put(join(e.config.registry, 'snapshots', run.revision!, 'idea/index.json'), {})
  const result = await sync(e)
  assert.equal(result.state, 'failed')
  assert.equal(result.issues[0]?.code, 'integrity_mismatch')
  assert.deepEqual(pointer(e), initial)
  assert.throws(
    () =>
      verifyPointer(initial, {
        registryId: 'demo',
        keyId: initial.keyId,
        publicKey: createPublicKey(
          readFileSync(join(project, 'contracts/v1/fixtures/demo-public.pem')),
        ),
      }),
    /invalid_signature/,
  )
  const trust = await readTrust(e.config)
  assert.throws(() => verifyPointer(initial, trust, 1, Date.parse(initial.expiresAt)), /expired/)
  assert.throws(() => verifyPointer(initial, trust, initial.sequence + 1), /rollback/)
})

test('an offline source remains browsable but cannot override an emergency withdrawal', async (t) => {
  const box = sandbox(t)
  const repo = box.source('ideas')
  const e = box.engine({ sources: [ideas] })
  await sync(e)
  renameSync(repo, repo + '-offline')
  box.override(id, 'withdrawn')
  const result = await sync(e)
  assert.equal(result.state, 'partial')
  assert.equal(result.counts.viewOnly, 1)
  assert.equal(result.counts.withdrawn, 1)
  const snapshot = await readSnapshot(e.config.registry, pointer(e))
  assert(snapshot.withdrawn.has(id))
  assert.equal(snapshot.records.get(draft)?.availability, 'view-only')
})
