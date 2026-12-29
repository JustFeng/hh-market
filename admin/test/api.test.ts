import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { standalone } from '../api/standalone.ts'
import { launch, sandbox } from './support.ts'

delete process.env.ADMIN_TOKEN_SHA256
const id = 'idea/ideas/reading-notes'
const path = 'overrides/' + id
const change = { visibility: 'hidden', pin: 2, reason: 'Pending review' }
const get = 'GET'
const put = 'PUT'

test('rejects untrusted headers, duplicate keys, malformed inputs and missing sessions before mutations', async t => {
  const box = sandbox()
  t.after(box.cleanup)
  const base = box.git('rev-parse', 'governance')
  const { core } = standalone()
  let calls = 0
  core.enqueueSync = async () => { calls++; return { runId: randomUUID() } }
  const app = await launch(box, { core })
  t.after(app.close)
  const { call } = app
  for (const route of ['session', 'items', 'runs', 'runs/' + randomUUID(), 'stats/summary']) {
    assert.equal((await call(get, route)).status, 401)
  }
  assert.equal((await call(put, path, change)).status, 401)
  assert.equal((await call('POST', 'sync', { mode: 'check' })).status, 401)
  for (const h of [{ origin: 'https://example.org' }, { host: 'example.org' }, { origin: '' }]) {
    assert.equal((await call('POST', 'session', { token: box.token }, h)).status, 403)
  }
  assert.equal((await call('POST', 'session', { token: box.token }, { 'content-type': 'text/plain' })).status, 400)
  const auth = await app.login()
  const item = (await call(get, 'items?limit=1', undefined, auth)).body.items[0]
  const request = { ...auth, 'if-match': item.etag, 'idempotency-key': randomUUID() }
  for (const h of [{ origin: 'https://example.org' }, { host: 'example.org' }, { 'x-csrf-token': '' }]) {
    assert.equal((await call(put, path, change, { ...request, ...h })).status, 403)
  }
  for (const h of [{ 'content-type': 'text/plain' }, { 'if-match': '*' }, { 'idempotency-key': '' }]) {
    assert.equal((await call(put, path, change, { ...request, ...h })).status, 400)
  }
  for (const extra of [{ pin: 0 }, { pin: 1.5 }, { reason: ' ' }, { reason: 'a'.repeat(501) },
    { reason: box.token }, { reason: 'https://example.org' }, { source: 'other' }]) {
    assert.equal((await call(put, path, { ...change, ...extra }, request)).status, 400)
  }
  for (const input of ['{"mode":"publish","m\\u006fde":"check"}', { mode: 'publish', url: 'bad' },
    { mode: 'check', sourceId: '../' }, '{', '"a"', ' '.repeat(4097)]) {
    assert.equal((await call('POST', 'sync', input, request)).status, 400)
  }
  for (const route of ['items?cursor=bad', 'items?limit=101', 'items?kind=invalid', 'items?kind=pet&kind=idea',
    'items?unexpected=1', 'items?page=0', 'items?page=1.5', 'items?pageSize=101', 'items?pageSize=0', 'runs?limit=0', 'runs/wrong']) assert.equal((await call(get, route, undefined, auth)).status, 400)
  assert.equal(calls, 0)
  assert.equal(box.git('rev-parse', 'governance'), base)
})

test('sync adapter receives one request per key and exposes paginated run detail', async t => {
  const box = sandbox()
  t.after(box.cleanup)
  const { core } = standalone()
  const enqueue = core.enqueueSync
  const requests: unknown[] = []
  core.enqueueSync = async input => { requests.push(input); return enqueue(input) }
  const app = await launch(box, { core })
  t.after(app.close)
  const { call } = app
  const key = randomUUID()
  const headers = { ...await app.login(), 'idempotency-key': key }
  const payload = { sourceId: 'ideas', mode: 'check' }
  const [first, second] = await Promise.all([call('POST', 'sync', payload, headers), call('POST', 'sync', payload, headers)])
  assert.equal(first.status, 202)
  assert.deepEqual(first.body, second.body)
  assert.deepEqual(requests, [{ ...payload, idempotencyKey: key }])
  assert.equal((await call('POST', 'sync', { mode: 'publish' }, headers)).status, 409)
  const runs = (await call(get, 'runs?limit=1', undefined, headers)).body
  const detail = (await call(get, 'runs/' + first.body.runId, undefined, headers)).body
  assert.deepEqual(runs.items, [detail])
  assert.equal(detail.state, 'failed')
  assert.equal((await call(get, 'runs?cursor=' + runs.nextCursor, undefined, headers)).body.items.length, 1)
  assert.equal((await call(get, 'runs?sourceId=plugins', undefined, headers)).body.items.length, 0)
  assert.equal((await call(get, 'runs/' + randomUUID(), undefined, headers)).status, 404)
})

test('concurrent CAS, public Git record, restart, replay and stale rejection', async t => {
  const box = sandbox()
  t.after(box.cleanup)
  const { core } = standalone()
  const requests: unknown[] = []
  core.enqueueSync = async input => { requests.push(input); return { runId: randomUUID() } }
  let app = await launch(box, { core })
  t.after(() => app.close())
  const auth = await app.login()
  const first = (await app.call(get, 'items?kind=idea&limit=1', undefined, auth)).body
  const next = (await app.call(get, 'items?kind=idea&cursor=' + first.nextCursor, undefined, auth)).body
  assert.notEqual(first.items[0].id, next.items[0].id)
  assert.deepEqual(Object.keys(first).sort(), ['items', 'nextCursor'])
  const suffix = (await app.call(get, 'items?sourceId=ideas&q=report&page=1', undefined, auth)).body
  assert.equal(suffix.total, 1)
  assert.equal(suffix.items[0].id, 'idea/ideas/weekly-report')
  const second = (await app.call(get, 'items?kind=idea&q=ideas&page=2&pageSize=1', undefined, auth)).body
  assert.deepEqual(second, { ...next, page: 2, pageSize: 1, total: 2 })
  for (const [kind, total] of [['plugin', 1], ['theme', 2], ['pet', 1], ['idea', 2]]) {
    const result = await app.call(get, 'items?kind=' + kind + '&pageSize=1', undefined, auth)
    assert.equal(result.body.total, total)
    assert.equal(result.body.items.length, 1)
    assert.equal(result.body.page, 1)
  }
  const requestsWithKeys = [randomUUID(), randomUUID()].map(key =>
    ({ ...auth, 'if-match': first.items[0].etag, 'idempotency-key': key }))
  const results = await Promise.all(requestsWithKeys.map(h => app.call(put, path, change, h)))
  assert.deepEqual(results.map(r => r.status).sort(), [202, 409])
  const winner = results.findIndex(r => r.status === 202)
  const headers = requestsWithKeys[winner]!
  assert.deepEqual(requests, [{ mode: 'publish', sourceId: 'ideas', idempotencyKey: headers['idempotency-key'] }])
  const accepted = results[winner]!
  assert.deepEqual((await app.call(put, path, change, headers)).body, accepted.body)
  assert.equal((await app.call(put, path, { ...change, pin: null }, headers)).status, 409)
  assert.equal(box.git('diff', '--name-only', 'governance^', 'governance'), path + '.json')
  const file = JSON.parse(box.git('show', 'governance:' + path + '.json'))
  assert.deepEqual(file, { ...change, id, updatedAt: file.updatedAt })
  const commit = box.git('rev-parse', 'governance')
  assert.equal(accepted.headers['x-governance-commit'], commit)
  await app.close()
  app = await launch(box, { core })
  assert.equal((await app.call(get, 'items', undefined, auth)).status, 401)
  const fresh = await app.login()
  const stored = (await app.call(get, 'items?q=' + id, undefined, fresh)).body.items[0]
  assert.equal(stored.visibility, 'hidden')
  assert.equal(stored.pin, 2)
  assert.equal(stored.etag, accepted.body.etag)
  assert.equal((await app.call(put, path, change, { ...headers, ...fresh, 'idempotency-key': randomUUID() })).status, 409)
  assert.equal(box.git('rev-parse', 'governance'), commit)
  const unpin = await app.call(put, path, { ...change, pin: null }, {
    ...fresh, 'idempotency-key': randomUUID(), 'if-match': stored.etag,
  })
  assert.equal(unpin.status, 202)
  assert.equal(JSON.parse(box.git('show', 'governance:' + path + '.json')).pin, null)
})

test('queue failure is recoverable with the same key without duplicating the Git commit', async t => {
  const box = sandbox()
  t.after(box.cleanup)
  let fail = true
  const { core } = standalone()
  core.enqueueSync = async () => {
    if (fail) throw Error('Suppressed upstream detail')
    return { runId: randomUUID() }
  }
  const app = await launch(box, { core })
  t.after(app.close)
  const auth = await app.login()
  const tag = (await app.call(get, 'items', undefined, auth)).body.items[0].etag
  const headers = { ...auth, 'idempotency-key': randomUUID(), 'if-match': tag }
  const failed = await app.call(put, path, change, headers)
  assert.equal(failed.status, 503)
  assert(!JSON.stringify(failed.body).includes('Suppressed'))
  fail = false
  assert.equal((await app.call(put, path, change, headers)).status, 202)
  assert.equal(box.git('rev-list', '--count', 'governance'), '2')
})
