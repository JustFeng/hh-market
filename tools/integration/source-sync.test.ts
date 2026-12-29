import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { closeServer } from '../../core/sources/registry.ts'
import { project } from '../../core/verify/inputs.ts'
import { commit, ideas, put, read, sandbox } from '../../core/tests/fixtures.ts'

test('CLI selects a configured mirror, explicit local sources or offline mode without probing paths', async (t) => {
  const box = sandbox(t)
  const repo = box.source('ideas', 'hh-market-catalog')
  const files = new Map<string, Buffer>()
  files.set('/ideas/index.json', readFileSync(join(repo, 'ideas/index.json')))
  for (const item of read(join(repo, 'ideas/index.json')).items)
    for (const { path } of item.files) files.set('/ideas/' + path, readFileSync(join(repo, 'ideas', path)))
  const calls: string[] = []
  const server = createServer((req, res) => {
    calls.push(req.url!)
    const bytes = files.get(req.url!)
    if (bytes) res.end(bytes)
    else res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => closeServer(server))
  const address = server.address()
  assert(address && typeof address === 'object')
  const rawBaseUrl = 'http://127.0.0.1:' + address.port + '/'
  const config = join(box.root, 'config.json')
  const sources = join(box.root, 'sources.json')
  const source = { ...ideas, ref: 'main', rawBaseUrl }
  put(sources, [source])
  put(config, { sources: [source], sourcePaths: { ideas: repo } })
  const env = {
    PATH: process.env.PATH,
    HH_MARKET_HOME: box.home,
    HH_MARKET_GOVERNANCE_REPO: box.governanceRepo,
    HH_MARKET_CONFIG: config,
    HH_MARKET_SOURCES: box.root,
  }
  async function cli(script: string, ...args: string[]) {
    return (await promisify(execFile)(process.execPath, [
      '--experimental-strip-types', join(project, 'tools/sync', script + '.ts'), ...args,
    ], { env, timeout: 15000 })).stdout
  }
  const check = async (...args: string[]) => {
    const run = JSON.parse(await cli('cli', '--mode', 'check', '--source', 'ideas', ...args))
    assert.equal(run.state, 'passed')
    assert.equal(run.counts.ready, 2)
    return run.sources[0]
  }
  assert.equal((await check()).transport, 'local-git')
  assert.equal((await check('--config', sources, '--offline')).transport, 'local-git')
  assert.deepEqual(calls, [])
  const remote = await check('--config', sources)
  assert.equal(remote.transport, 'remote-index')
  assert.equal(remote.commitSource, 'index-digest')
  assert.equal(remote.commit, remote.indexSha256.slice(0, 40))
  assert.equal(remote.indexUrl, rawBaseUrl + 'ideas/index.json')
  assert.deepEqual(calls.sort(), [...files.keys()].sort())

  const args = ['--source', 'ideas', '--repo', repo]
  await cli('source-index', ...args, '--check')
  const path = join(repo, 'ideas/items/weekly-report/market.json')
  put(path, { ...read(path), author: 'New author' })
  commit(repo)
  await assert.rejects(cli('source-index', ...args, '--check'), /stale_index/)
  await cli('source-index', ...args)
  await cli('source-index', ...args, '--check')
})
