import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Worker } from 'node:worker_threads'
import fixture from '../../contracts/v1/fixtures/stats.json' with { type: 'json' }
import { standalone } from '../api/standalone.ts'
import { eventLimiter } from '../stats/store.ts'
import { launch, sandbox } from './support.ts'

delete process.env.ADMIN_TOKEN_SHA256
const event = fixture.events[0]!
const route = 'stats/events'
const query = 'stats/summary'
const publicHeaders = { host: 'market.example.org', origin: 'https://market.example.org' }

test('public reporting accepts exact published versions only and limits requests independently', async t => {
  const box = sandbox()
  t.after(box.cleanup)
  let now = Date.now()
  const app = await launch(box, { now: () => now })
  t.after(app.close)
  const { call } = app
  for (const extra of [{ count: 2 }, { day: '2026-12-27' }, { person: 'no' },
    { event: 'view' }, { version: 'latest' }, { id: 'bad' }]) {
    assert.equal((await call('POST', route, { ...event, ...extra }, publicHeaders)).status, 400)
  }
  for (const extra of [{ version: '1.2.2' }, { id: 'plugin/plugins/unknown' }]) {
    assert.equal((await call('POST', route, { ...event, ...extra }, publicHeaders)).status, 404)
  }
  assert.equal((await call('POST', route, event, { ...publicHeaders, origin: 'https://example.org' })).status, 403)
  assert.equal((await call('GET', query, undefined, publicHeaders)).status, 404)
  const auth = await app.login()
  assert.deepEqual((await call('GET', query, undefined, auth)).body.items, [])
  now += 60_000
  for (let n = 0; n < 120; n++) {
    const response = await call('POST', route, event, publicHeaders)
    assert.equal(response.status, 204)
    assert.equal(response.body, '')
  }
  const blocked = await call('POST', route, event, publicHeaders)
  assert.equal(blocked.status, 429)
  assert.equal(blocked.headers['retry-after'], '60')
  const data = (await call('GET', query, undefined, auth)).body.items
  assert.equal(data[0].downloads, 120)
  now += 60_000
  assert.equal((await call('POST', route, event, publicHeaders)).status, 204)
  const limit = eventLimiter(() => now, 2, 3)
  limit('a')
  limit('a')
  assert.throws(() => limit('a'), /rate_limited/)
  limit('b')
  assert.throws(() => limit('c'), /rate_limited/)
  now += 60_000
  limit('c')
})

test('UTC rollover, fixture distribution, inclusive filters and stable paginated cursors', async t => {
  const box = sandbox()
  t.after(box.cleanup)
  let now = Date.parse('2026-12-26T23:59:59Z')
  const { catalog } = standalone()
  const published = catalog.isPublished
  catalog.isPublished = async (id, version) => (id === event.id && version === '1.2.2') || published(id, version)
  const app = await launch(box, { now: () => now, catalog })
  t.after(app.close)
  const auth = await app.login()
  const fetch = async (q = '') => app.call('GET', query + q, undefined, auth)
  const older = { ...event, version: '1.2.2' }
  for (const row of [older, { ...older, event: 'install' }, event, event, { ...event, event: 'update' }]) {
    assert.equal((await app.call('POST', route, row)).status, 204)
  }
  now += 1000
  for (const row of fixture.events) assert.equal((await app.call('POST', route, row)).status, 204)
  assert.deepEqual((await fetch()).body, fixture.summary)
  const base = '?kind=plugin&limit=2'
  const page = (await fetch(base)).body
  assert.equal(page.items.length, 2)
  const end = (await fetch(base + '&cursor=' + page.nextCursor)).body
  assert.equal(end.nextCursor, null)
  assert.deepEqual([...page.items, ...end.items], fixture.summary.items.filter(row => row.id === event.id))
  assert.equal((await fetch('?kind=theme&cursor=' + page.nextCursor)).status, 400)
  for (const field of ['id', 'itemId']) {
    const list = await fetch('?' + field + '=' + event.id + '&from=2026-12-26&to=2026-12-26')
    assert.deepEqual(list.body.items, fixture.summary.items.slice(-2))
  }
  for (const q of ['from=2026-02-29', 'to=tomorrow', 'from=2026-12-27&to=2026-12-26',
    'id=unknown', 'cursor=bad', 'limit=101', 'from=2026-12-26&from=2026-12-27']) {
    assert.equal((await fetch('?' + q)).status, 400)
  }
})

test('parallel SQLite connections do not lose increments and keep only daily counters after restart', async t => {
  const box = sandbox()
  t.after(box.cleanup)
  const now = () => Date.parse('2026-12-27T00:00:00Z')
  const first = await launch(box, { now })
  try {
    const workers = Array.from({ length: 4 }, (_, index) => {
      const code = `import { openStats } from '${new URL('../stats/store.ts', import.meta.url)}'
        import { workerData } from 'node:worker_threads'
        const db = openStats(workerData.directory, () => workerData.clock)
        for (let i = 0; i < 50; i++) db.record(workerData.event)
        db.close()`
      const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(code)), {
        workerData: { directory: box.directory, clock: now(), event: { ...event, version: index ? '1.2.3' : '1.2.2' } },
      })
      return once(worker, 'exit')
    })
    const posts = Array.from({ length: 30 }, () => first.call('POST', route, event))
    const [exits, responses] = await Promise.all([Promise.all(workers), Promise.all(posts)])
    assert(exits.every(([status]) => status === 0))
    assert(responses.every(r => r.status === 204))
  } finally {
    await first.close()
  }
  const second = await launch(box, { now })
  t.after(second.close)
  const rows = (await second.call('GET', query, undefined, await second.login())).body.items
  assert.deepEqual(rows.map((row: { downloads: number }) => row.downloads), [50, 180])
  const db = new DatabaseSync(join(box.directory, 'stats.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
      .map(row => row.name), ['market_daily_stats'])
    assert.deepEqual(db.prepare('PRAGMA table_info(market_daily_stats)').all().map(row => row.name),
      ['day', 'id', 'version', 'downloads', 'installs', 'updates'])
  } finally { db.close() }
})
