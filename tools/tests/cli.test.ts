import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { readFileSync, existsSync } from 'node:fs'
import { get } from 'node:https'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { loopback, closeServer } from '../../core/sources/registry.ts'
import { project } from '../../core/verify/inputs.ts'
import { read, sandbox, sampleConfig } from '../../core/tests/fixtures.ts'
import { routePlan, layout } from '../serve/sites.ts'

const execute = promisify(execFile)
function commands(box: ReturnType<typeof sandbox>) {
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    HH_MARKET_HOME: box.home,
    HH_MARKET_CONFIG: sampleConfig,
    HH_MARKET_OFFLINE: '1',
    HH_MARKET_GOVERNANCE_REPO: box.governanceRepo,
    HH_MARKET_SOURCES: process.env.HH_MARKET_SOURCES,
    XDG_CONFIG_HOME: join(box.root, 'config'),
  }
  const run = async (file: string, ...args: string[]) => {
    const { stdout } = await execute(
      process.execPath,
      ['--experimental-strip-types', join(project, 'tools', file, 'cli.ts'), ...args],
      { env, timeout: 60000 },
    )
    return JSON.parse(stdout)
  }
  return {
    sync: (...args: string[]) => run('sync', ...args),
    demo: (...args: string[]) => run('demo', ...args),
  }
}
function request(url: string, ca: Buffer) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    get(url, { ca, agent: false, timeout: 5000 }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () =>
        resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString() }),
      )
    })
      .on('error', reject)
      .on('timeout', () => reject(new Error('request timeout')))
  })
}

test('CLI serializes separate processes and persists an idempotent receipt', async (t) => {
  const box = sandbox(t)
  const { sync } = commands(box)
  const result = await sync('--mode', 'check', '--source', 'ideas')
  assert.equal(result.state, 'passed')
  assert.equal(result.sources[0].transport, 'local-git')
  assert.equal(result.counts.checked, 2)
  const path = join(box.home, 'public/registry/v1/current.json')
  assert(!existsSync(path))
  const publish = (key: string) =>
    sync('--mode', 'publish', '--source', 'ideas', '--idempotency-key', key)
  const [one, again, two] = await Promise.all([
    publish('once'),
    publish('once'),
    publish('another'),
  ])
  assert.equal(one.runId, again.runId)
  assert.notEqual(one.runId, two.runId)
  assert.equal(read(path).sequence, 2)
  assert.deepEqual(
    (await sync('--history')).map((p: { revision: string }) => p.revision),
    [one.revision],
  )
  const reset = await sync('--revision', one.revision)
  assert.equal(reset.revision, one.revision)
  assert.equal(read(path).sequence, 3)
  await assert.rejects(sync('--mode', 'unknown'))
})

test('prepare, start, switch layouts and stop only this demo with trusted TLS', async (t) => {
  const box = sandbox(t)
  const { demo } = commands(box)
  const prepared = await demo('prepare')
  const ca = readFileSync(prepared.certificate)
  const unrelated = createServer((_req, res) => res.end('ready')).listen(0, loopback())
  await once(unrelated, 'listening')
  try {
    const first = await demo('start')
    assert.equal(first.sites.length, 1)
    assert.equal(first.mode, 'hub')
    assert.equal(first.sites[0].markets.length, 4)
    assert.equal((await request(first.sites[0].url, ca)).status, 200)
    const trust = read(first.clientConfig)
    assert.equal(trust.registryRoot, first.registryUrl)
    assert.equal(trust.publicKeyFile, prepared.publicKey)
    assert.equal(trust.minimumSequence, first.sequence)
    const current = JSON.parse((await request(first.registryUrl + 'current.json', ca)).body)
    assert.equal(current.revision, first.revision)
    assert.equal((await request(first.registryUrl + 'keys/signing.pem', ca)).status, 404)
    assert.equal((await fetch(first.npmRegistry + '/-/ping')).status, 200)
    const split = await demo('start', '--mode', 'multi-home', '--layout', 'split')
    assert.equal(split.sites.length, 4)
    assert.equal(split.mode, 'multi-home')
    assert.equal(split.revision, first.revision)
    assert.equal(split.sequence, first.sequence)
    assert.equal(split.registryUrl, first.registryUrl)
    assert.equal(split.npmRegistry, first.npmRegistry)
    assert.equal(split.adminUrl, first.adminUrl)
    assert.equal(new Set(split.sites.map((x: { origin: string }) => x.origin)).size, 4)
    for (const site of split.sites) {
      const root = site.origin + '/registry/v1/snapshots/' + current.revision + '/'
      assert.equal((await request(site.url, ca)).status, 200)
      for (const k of ['idea', 'theme', 'pet', 'plugin']) {
        assert.equal(
          (await request(root + k + '/index.json', ca)).status,
          site.markets.includes(k) ? 200 : 404,
        )
      }
    }
    const unified = await demo('start', '--mode', 'multi-home')
    assert.equal(unified.sites.length, 1)
    assert.equal(unified.mode, 'multi-home')
    assert.equal(unified.sites[0].origin, first.sites[0].origin)
    const { stopped } = await demo('stop')
    assert.equal(stopped, true)
    assert.deepEqual(await demo('stop'), { stopped: false })
    await assert.rejects(request(first.registryUrl + 'current.json', ca))
    assert(unrelated.listening)
  } finally {
    await demo('stop')
    await closeServer(unrelated)
  }
})

test('mixed origins keep the local route relative and identify every remote category', () => {
  const config = read(join(project, 'config/routes.json'))
  const origins = ['idea', 'pet', 'theme', 'plugin'].map((kind) => 'https://example.org/' + kind)
  const split = routePlan(config, origins, 'split')
  assert.deepEqual(
    split.map((s) => s.enabledMarkets),
    [['idea'], ['pet'], ['theme'], ['plugin']],
  )
  assert.equal(split[0]!.routes.idea.base, '/market/ideas/')
  assert.equal(split[0]!.routes.theme.base, origins[2] + '/market/themes/')
  assert(!split[0]!.allowedOrigins.includes(origins[0]!))
  assert.throws(() => layout('other', 'unified'), /invalid_layout/)
})
