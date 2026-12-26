import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ajv, contracts, fixtures, read, registry, type Document } from './files.ts'

type Matches = (name: string, data: unknown) => boolean

export function checkCatalog(matches: Matches) {
  const bridge = read(resolve(contracts, 'bridge.openapi.json'))
  const op = bridge.paths['/catalog'].get
  assert.equal(bridge.servers[0].url, '/v1/market')
  assert.deepEqual(op.security ?? bridge.security, [{ gateway: [] }])
  assert.equal(
    op.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/Catalog',
  )
  const registryParam = op.parameters.find((p: Document) => p.name === 'registry')
  const kind = op.parameters.find((p: Document) => p.name === 'kind')
  assert(registryParam.required && !kind.required && op.responses['400'])
  const acceptsKind = ajv.compile(kind.schema)
  const allowed = ['idea', 'theme', 'plugin']
  assert.deepEqual([...kind.schema.enum].sort(), [...allowed].sort())
  assert(!acceptsKind('pet'))

  const example = read(resolve(fixtures, 'catalog.json'))
  assert(matches('bridge.Catalog', example))
  const { current, indexes } = example
  assert.deepEqual(current, read(resolve(registry, 'current.json')))
  const snapshot = resolve(registry, 'snapshots', current.revision)
  for (const name of allowed) {
    const index = read(resolve(snapshot, name, 'index.json'))
    assert(acceptsKind(name))
    assert.deepEqual(
      indexes.find((x: Document) => x.kind === name),
      index,
    )
    assert(matches('bridge.Catalog', { current, indexes: [index] }))
  }
  const pet = read(resolve(snapshot, 'pet/index.json'))
  assert(!matches('bridge.Catalog', { current, indexes: [pet] }))
  assert(!matches('bridge.Catalog', { current, indexes: [...indexes, pet] }))
  assert(!matches('bridge.Catalog', { current, indexes: [indexes[0], indexes[0], indexes[2]] }))
  assert(!matches('bridge.Catalog', { current, indexes: [{ ...pet, kind: 'theme' }] }))
  assert(!matches('bridge.Catalog', { current: {}, indexes }))
  console.log('App catalog accepts three kinds and excludes pet cards')
}

export function checkStats(matches: Matches) {
  const api = read(resolve(contracts, 'admin.openapi.json'))
  const post = api.paths['/stats/events'].post
  const get = api.paths['/stats/summary'].get
  assert.equal(api.servers[0].url, '/api/v1')
  assert.deepEqual(post.security, [])
  assert.deepEqual(get.security ?? api.security, [{ sessionCookie: [] }])
  assert.equal(
    post.requestBody.content['application/json'].schema.$ref,
    '#/components/schemas/StatsEvent',
  )
  assert.equal(
    get.responses['200'].content['application/json'].schema.$ref,
    '#/components/schemas/StatsSummary',
  )
  assert.equal(post.requestBody.required, true)
  assert(post.responses['204'] && post.responses['429'].headers['Retry-After'])
  assert(get.responses['401'] && get.responses['200'].headers['Cache-Control'])
  const { events, summary } = read(resolve(fixtures, 'stats.json'))
  for (const event of events) assert(matches('admin.StatsEvent', event))
  assert(
    matches('admin.StatsEvent', { id: 'pet/pets/demo-pet', version: 'edition_A', event: 'update' }),
  )
  assert(
    !matches('admin.StatsEvent', {
      id: 'theme/themes/demo-theme',
      version: 'edition_A',
      event: 'update',
    }),
  )
  assert(matches('admin.StatsSummary', summary))
  for (const extra of [
    { account: 'x' },
    { day: '2026-12-25' },
    { count: 5 },
    { event: 'view' },
    { version: 'latest' },
    { id: 'invalid' },
  ]) {
    assert(!matches('admin.StatsEvent', { ...events[0], ...extra }))
  }
  for (const extra of [
    { downloads: -1 },
    { updates: 0.5 },
    { day: '2026-02-30' },
    { device: 'x' },
  ]) {
    assert(!matches('admin.StatsDailyCount', { ...summary.items[0], ...extra }))
  }

  const db = new DatabaseSync(':memory:')
  try {
    db.exec(readFileSync(resolve(contracts, 'stats.sqlite.sql'), 'utf8'))
    const add = db.prepare(`
      INSERT INTO market_daily_stats (day, id, version, downloads, installs, updates)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(day, id, version) DO UPDATE SET
        downloads = downloads + excluded.downloads,
        installs = installs + excluded.installs,
        updates = updates + excluded.updates
    `)
    function record(day: string, event: Document) {
      assert(matches('admin.StatsEvent', event))
      const delta = ['download', 'install', 'update'].map((name) => Number(name === event.event))
      add.run(day, event.id, event.version, ...delta)
    }
    for (const event of events) record('2026-12-27', event)
    const previous = { ...events[0], version: '1.2.2' }
    for (const event of [
      previous,
      { ...previous, event: 'install' },
      events[0],
      events[0],
      { ...events[0], event: 'update' },
    ])
      record('2026-12-26', event)
    const rows = db
      .prepare('SELECT * FROM market_daily_stats ORDER BY day DESC, id, version')
      .all()
      .map((row) => ({ ...row }))
    assert.deepEqual(rows, summary.items)
    assert.throws(() => add.run('2026-02-30', events[0].id, '1.2.3', 1, 0, 0))
    assert.throws(() => add.run('2026-12-25', events[0].id, '1.2.3', -1, 0, 0))
  } finally {
    db.close()
  }
  console.log('Anonymous event validation and SQLite daily version counts passed')
}
