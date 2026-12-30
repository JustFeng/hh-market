import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { setDefaultCACertificates, getCACertificates } from 'node:tls'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { startService } from '../demo/service.ts'
import { sha256 } from '../../core/verify/inputs.ts'
import { sandbox, git, sampleConfig } from '../../core/tests/fixtures.ts'

test('one HTTPS service connects the portal, admin session, Git CAS, sync and daily statistics', async (t) => {
  const box = sandbox(t)
  const token = randomBytes(32).toString('base64url')
  const previous = { ...process.env }
  const roots = getCACertificates()
  Object.assign(process.env, {
    HH_MARKET_HOME: box.home,
    HH_MARKET_OFFLINE: '1',
    HH_MARKET_GOVERNANCE_REPO: box.governanceRepo,
    XDG_CONFIG_HOME: join(box.root, 'config'),
    ADMIN_TOKEN_SHA256: sha256(token),
  })
  process.env.HH_MARKET_CONFIG = sampleConfig
  delete process.env.HH_MARKET_ADMIN_MODULE
  delete process.env.HH_MARKET_PORTAL_MODULE
  delete process.env.HH_MARKET_TLS_CERT
  delete process.env.HH_MARKET_TLS_KEY
  const service = await startService({ mode: 'hub', layout: 'unified' })
  try {
    const info = service.describe()
    assert(info.portal && info.adminUrl)
    const portal = info.sites[0]!.origin
    const origin = new URL(info.adminUrl).origin
    assert.notEqual(new URL(origin).hostname, new URL(portal).hostname)
    setDefaultCACertificates([readFileSync(info.certificate, 'utf8')])
    const api = origin + '/api/v1'
    const read = async (url: string, init: RequestInit = {}, status = 200) => {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) })
      assert.equal(response.status, status, url)
      return response
    }
    const json = async (url: string, init: RequestInit = {}) =>
      (await (await read(url, init)).json()) as Record<string, any>
    for (const path of ['/market/', '/zh/market/ideas/'])
      assert.match(await (await read(portal + path)).text(), /<html/)
    const catalog = portal + '/api/v1/catalog'
    const all = await json(catalog)
    assert.equal(all.total, 6)
    assert.equal(all.pageSize, 12)
    const ids = new Set<string>()
    for (let page = 1; page <= 3; page++) {
      const part = await json(catalog + '?q=i&pageSize=2&page=' + page)
      assert.equal(part.page, page)
      assert.equal(part.pageSize, 2)
      assert.equal(part.total, 6)
      assert.equal(part.items.length, 2)
      for (const card of part.items) ids.add(card.id)
    }
    assert.equal(ids.size, 6)
    assert.equal((await json(catalog + '?q=Community')).total, 5)
    assert.deepEqual((await json(catalog + '?page=4&pageSize=2')).items, [])
    assert.equal((await json(catalog + '?q=读书笔记')).total, 1)
    for (const kind of ['plugin', 'theme', 'pet', 'idea']) {
      const result = await json(catalog + '?kind=' + kind + '&pageSize=1')
      assert.equal(result.total, ['theme', 'idea'].includes(kind) ? 2 : 1)
      assert(result.items[0].id.startsWith(kind + '/'))
    }
    for (const query of ['page=0', 'page=1.2', 'pageSize=-1', 'pageSize=101', 'kind=unknown'])
      await read(catalog + '?' + query, {}, 400)
    await read(api + '/items', {}, 401)
    await read(portal + '/api/v1/items', {}, 404)
    const bodyHeaders = { 'Content-Type': 'application/json' }
    const session = await read(api + '/session', {
      method: 'POST',
      headers: { ...bodyHeaders, origin },
      body: JSON.stringify({ token }),
    })
    const cookie = session.headers.get('set-cookie')!.split(';')[0]!
    const { csrfToken } = (await session.json()) as { csrfToken: string }
    const headers = { origin, cookie }
    const write = { ...headers, ...bodyHeaders, 'X-CSRF-Token': csrfToken }
    const id = 'pet/pets/demo-pet'
    const post = {
      method: 'POST',
      headers: { ...bodyHeaders, origin: portal },
      body: JSON.stringify({ id, version: '1.0.0', event: 'download' }),
    }
    await read(portal + '/api/v1/stats/events', post, 204)
    const totals = await json(api + '/stats/summary', { headers })
    assert.equal(totals.items[0].downloads, 1)
    const items = () => json(api + '/items', { headers })
    const original = (await items()).items
    assert.equal(original.length, 6)
    for (const visibility of ['hidden', 'withdrawn', 'normal']) {
      const item = (await items()).items.find((v: { id: string }) => v.id === id)
      const change = await read(
        api + '/overrides/' + id,
        {
          method: 'PUT',
          headers: { ...write, 'If-Match': item.etag, 'Idempotency-Key': randomUUID() },
          body: JSON.stringify({ visibility, pin: null, reason: 'Review sample' }),
        },
        202,
      )
      const { runId } = (await change.json()) as { runId: string }
      const commit = change.headers.get('X-Governance-Commit')
      assert.equal(commit, git(box.governanceRepo, 'rev-parse', 'governance'))
      let completed = false
      for (let i = 0; i < 120; i++) {
        const report = await json(api + '/runs/' + runId, { headers })
        if (report.state === 'failed' || report.state === 'partial')
          assert.fail(JSON.stringify(report.issues))
        const current = await json(portal + '/registry/v1/current.json')
        if (report.state === 'passed' && report.revision === current.revision) {
          const active = await read(api + '/items', { headers })
          assert.equal(active.headers.get('X-Active-Revision'), report.revision)
          assert.equal(active.headers.get('X-Active-Governance'), commit)
          assert.equal(report.governanceCommit, commit)
          assert.equal(report.sources[0].transport, 'local-git')
          const root = portal + '/registry/v1/snapshots/' + current.revision + '/'
          assert.equal(
            (await json(root + 'withdrawn.json')).items.includes(id),
            visibility === 'withdrawn',
          )
          assert.equal(
            Boolean((await json(root + 'unlisted.json')).items[id]),
            visibility === 'hidden',
          )
          assert.equal(
            (await json(root + 'pet/index.json')).items.length,
            visibility === 'normal' ? 1 : 0,
          )
          assert.equal((await json(catalog + '?kind=pet')).total, visibility === 'normal' ? 1 : 0)
          completed = true
          break
        }
        await delay(100)
      }
      assert(completed, 'Publication did not become active')
      if (visibility === 'withdrawn') await read(portal + '/api/v1/stats/events', post, 404)
    }
    for (const mode of ['hub', 'multi-home'] as const)
      for (const layout of ['unified', 'split'] as const) {
        const updated = await service.configure({ mode, layout })
        assert.equal(updated.adminUrl, info.adminUrl)
        assert.equal(updated.npmRegistry, info.npmRegistry)
        assert.equal(updated.sites.length, layout === 'split' ? 4 : 1)
        for (const site of updated.sites) {
          const html = await (await read(site.url)).text()
          const page = await json(site.origin + '/api/v1/catalog?pageSize=1')
          assert.equal(page.items.length, 1)
          assert(site.markets.includes(page.items[0].id.split('/')[0]))
          if (layout === 'split') assert(page.total <= 2)
          assert(html.includes('"mode":"' + mode + '"'))
        }
        assert.equal((await items()).items.length, 6)
      }
  } finally {
    await service.close()
    setDefaultCACertificates(roots)
    process.env = previous
  }
})
