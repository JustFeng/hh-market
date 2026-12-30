import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { sandbox, sample, sampleConfig, put } from '../../core/tests/fixtures.ts'
import { project } from '../../core/verify/inputs.ts'

test('dispatches accept only a configured repository, identity and ref and remain read-only', async (t) => {
  const box = sandbox(t)
  const path = join(box.root, 'event.json')
  const repo = 'JustFeng/hh-market-catalog'
  const payload = {
    repo,
    ref: 'refs/heads/main',
    repositoryId: 12345,
  }
  function dispatch(input: unknown) {
    put(path, { action: 'market-source', client_payload: input })
    return promisify(execFile)(
      process.execPath,
      ['--experimental-strip-types', join(project, 'tools/sync/event.ts')],
      {
        timeout: 30000,
        env: {
          PATH: process.env.PATH,
          HH_MARKET_CATALOG_ID: '12345',
          GITHUB_RUN_ID: '123',
          GITHUB_EVENT_PATH: path,
          HH_MARKET_HOME: box.home,
          HH_MARKET_CONFIG: sampleConfig,
          HH_MARKET_OFFLINE: '1',
          HH_MARKET_GOVERNANCE_REPO: box.governanceRepo,
          HH_MARKET_SOURCES: process.env.HH_MARKET_SOURCES,
        },
      },
    )
  }
  assert(sample.sources.find((s) => s.repo === repo))
  const first = JSON.parse((await dispatch(payload)).stdout)
  assert.equal(first.state, 'passed')
  assert.equal(first.sourceId, undefined)
  assert.equal(first.counts.checked, 6)
  assert.deepEqual(first.sources.map((s: { sourceId: string }) => s.sourceId).sort(),
    ['ideas', 'pets', 'plugins', 'themes'])
  assert.equal(JSON.parse((await dispatch(payload)).stdout).runId, first.runId)
  for (const extra of [
    { ref: 'refs/heads/other' },
    { repositoryId: 1 },
    { repo: 'Example/other' },
    { commit: 'requested' },
  ]) {
    await assert.rejects(dispatch({ ...payload, ...extra }), /Rejected market dispatch/)
  }
  assert(!existsSync(join(box.home, 'keys')))
  assert(!existsSync(join(box.home, 'public')))
})
