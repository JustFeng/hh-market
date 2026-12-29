import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../build.mjs'
import { en, zh } from '../locales/market.js'
import { appLink, importLink, hrefFor, kinds, parseRoute, routesFor } from '../portal/routes.js'
import { compatible, filterCards, catalogPage } from '../portal/catalog.js'
import { member } from '../portal/preview.js'
import { readSnapshot, inputs } from '../snapshot.mjs'
import { web, json, temporary, snapshot, vectors, defaults } from './support.mjs'

test('all five supplied transparent PNGs match the published attribution', () => {
  const provenance = readFileSync(join(web, 'assets/ASSETS.md'), 'utf8')
  for (const hero of ['hero', 'ideas', 'pets', 'themes', 'plugins']) {
    const name = 'market-' + hero + '-hi.png'
    const bytes = readFileSync(join(web, 'assets', name))
    assert.equal(bytes.readUInt32BE(0), 0x89504e47)
    assert.equal(bytes.readUInt32BE(16), 560)
    assert.equal(bytes.readUInt32BE(20), 560)
    assert.equal(bytes[25], 6)
    const row = provenance.split('\n').find(line => line.includes(name))
    assert(row.includes(createHash('sha256').update(bytes).digest('hex')))
  }
})

test('app links have six canonical fields, including opaque pet versions', () => {
  for (const { ref, url } of vectors.accepted) {
    const item = { ...ref, source: { sourceId: ref.source }, extra: 'discard' }
    assert.equal(appLink(ref.registry, item), decodeURI(url))
  }
  const data = { source: { sourceId: 'pets' }, kind: 'pet', slug: 'demo', version: 'edition_A' }
  assert(appLink('demo', data).endsWith('&version=edition_A'))
  for (const change of [{ kind: 'theme' }, { slug: 'invalid/path' }, { version: '1&v=2' },
    { source: {} }, { version: undefined }, { kind: 'other' }]) {
    assert.throws(() => appLink('demo', { ...data, ...change }))
  }
})

test('import links bind the signed ID to the site pointer without a redirect target', () => {
  for (const origin of ['https://store.example.org:8443', 'http://localhost:8000', 'http://[::1]:3000']) {
    for (const kind of kinds) {
      const id = kind + '/custom-source/slug-1'
      const url = new URL(importLink(kind, id, origin, '/mounted/'))
      assert.equal(url.protocol + '//' + url.host + url.pathname, 'hiharness://market/import')
      assert.deepEqual([...url.searchParams], [['kind', kind], ['id', id],
        ['source', origin + '/mounted/registry/v1/current.json']])
    }
  }
  const site = 'https://market.example.org'
  const id = 'idea/ideas/weekly-report'
  for (const origin of ['javascript:alert(1)', 'file:///tmp', 'data:text/html,test', '//evil.example',
    'https://user:pass@host', site + '?target=x', site + '#fragment', site + '/path'])
    assert.throws(() => importLink('idea', id, origin))
  for (const base of ['//evil.example/', '/../', '/%2e%2e/', '/?next=evil', '/#x'])
    assert.throws(() => importLink('idea', id, site, base))
  for (const bad of ['theme/ideas/demo', id + '&source=x', id + '/extra', id + '%2f', id + '<img>', null])
    assert.throws(() => importLink('idea', bad, site))
  assert.throws(() => importLink('custom', 'custom/ideas/demo', site))
})

test('each category searches all pages, with stable order and no result cap', () => {
  for (const kind of kinds) {
    const cards = Array.from({ length: 257 }, (_, i) => ({
      id: kind + '/examples/n-' + i, tags: ['work'], author: 'Community',
      copy: { en: { title: 'Test ' + i }, 'zh-CN': { title: '测试 ' + i } },
    }))
    const ids = []
    for (let page = 1; page <= 8; page++) {
      const params = new URLSearchParams({ q: '测试', page, pageSize: 37 })
      const part = catalogPage(cards, params, 'en', {})
      assert.equal(part.total, 257)
      assert.equal(part.page, page)
      assert.equal(part.pageSize, 37)
      ids.push(...part.items.map(i => i.id))
    }
    assert.deepEqual(ids, cards.map(i => i.id))
    assert.equal(catalogPage(cards, new URLSearchParams('q=测试+256'), 'zh-CN', {}).items[0].id, cards.at(-1).id)
  }
})

test('localized local and cross-site navigation preserves only approved parameters', () => {
  const config = structuredClone(defaults)
  config.basePath = '/gallery/'
  config.allowedOrigins = ['https://market.example.org']
  config.routes.pet = { base: 'https://market.example.org/market/pets/' }
  const site = routesFor(config, { ENABLED_MARKETS: 'idea,theme,plugin' })
  const input = { locale: 'zh-CN', search: '?q=notes&tag=work&sort=name&other=test', theme: 'dark' }
  const path = hrefFor(site, { ...input, kind: 'idea', id: 'idea/ideas/weekly-report' })
  assert.equal(path, '/gallery/zh/market/ideas/ideas/weekly-report/?q=notes&tag=work&sort=name')
  assert.equal(parseRoute(site, path.split('?')[0]).id, 'idea/ideas/weekly-report')
  assert.equal(hrefFor(site, { ...input, kind: 'pet' }), 'https://market.example.org/zh/market/pets/?theme=dark')
  assert.equal(hrefFor(site, { ...input, kind: 'pet', theme: 'other' }), 'https://market.example.org/zh/market/pets/')
  assert.equal(parseRoute(site, '/gallery/market/pets/'), null)
  assert.equal(parseRoute(site, '/gallery/market/ideas/../bad/'), null)
})

test('invalid deployment modes, routes and external origins fail closed', () => {
  for (const env of [{ PORTAL_MODE: 'other' }, { SHOW_CROSS_NAV: 'yes' }, { ENABLED_MARKETS: 'pet,pet' },
    { ENABLED_MARKETS: 'other' }, { ENABLED_MARKETS: '' }]) assert.throws(() => routesFor(defaults, env))
  for (const base of ['/market/', '/market/ideas/', '/zh/market/', '/assets/', '/a/../', '//example.org/']) {
    const config = structuredClone(defaults)
    config.routes.pet = { base }
    assert.throws(() => routesFor(config))
  }
  for (const base of ['https://example.org/', '//example.org/', 'https://market.example.org/a/../',
    'https://market.example.org/zh/pets/', 'https://market.example.org/?x=1', 'javascript:alert(0)']) {
    const config = structuredClone(defaults)
    config.routes.pet = { base }
    config.allowedOrigins = ['https://market.example.org']
    assert.throws(() => routesFor(config, { ENABLED_MARKETS: 'idea' }))
  }
})

test('hub and dedicated builds cover every local home and detail in both languages', t => {
  const temp = temporary(t)
  for (const mode of ['hub', 'multi-home']) {
    const { out, site, pages } = build({ env: { PORTAL_MODE: mode }, out: join(temp, mode) })
    assert.equal(pages, mode === 'hub' ? 22 : 30)
    const files = readdirSync(join(out, 'assets')).filter(name => name.startsWith('market-'))
    const illustrations = mode === 'hub' ? ['hero', ...kinds.map(k => k + 's')] : kinds.map(k => k + 's')
    assert.deepEqual(files.sort(), illustrations.map(key => 'market-' + key + '-hi.png').sort())
    for (const locale of ['en', 'zh-CN']) {
      for (const kind of [null, ...kinds]) {
        const html = readFileSync(join(out, hrefFor(site, { locale, kind }), 'index.html'), 'utf8')
        if (mode === 'multi-home' && kind) {
          const alias = (locale === 'en' ? '/' : '/zh/') + kind + 's/'
          assert.deepEqual(parseRoute(site, alias), { locale, kind })
          assert.equal(readFileSync(join(out, alias, 'index.html'), 'utf8'), html)
        }
        assert(html.includes('<html lang="' + locale + '">'))
        assert(html.includes('hreflang="zh-CN"'))
        assert(html.indexOf('theme.js') < html.indexOf('stylesheet'))
      }
      for (const { ref } of vectors.accepted) {
        const id = [ref.kind, ref.source, ref.slug].join('/')
        assert(existsSync(join(out, hrefFor(site, { locale, kind: ref.kind, id }), 'index.html')))
      }
    }
  }
})

test('single-site build only mirrors its selected category and objects', t => {
  const env = { PORTAL_MODE: 'multi-home', SHOW_CROSS_NAV: 'false', ENABLED_MARKETS: 'pet' }
  const { out, site, pages } = build({ env, out: join(temporary(t), 'site') })
  assert.equal(pages, 8)
  assert.equal(site.crossNav, false)
  assert.deepEqual(Object.keys(site.routes), ['pet'])
  assert.equal(readdirSync(join(out, 'registry/v1/objects')).length, 2)
  assert(!existsSync(join(out, 'market/themes')))
  assert(!existsSync(join(out, 'assets/market-hero-hi.png')))
  assert(existsSync(join(out, 'assets/market-pets-hi.png')))
  assert(!readdirSync(out, { recursive: true }).some(path => path.includes('idea/index.json')))
})

test('invalid signature, key, expiry, rollback and digests cannot replace good output', t => {
  const temp = temporary(t)
  const out = join(temp, 'site')
  build({ out, env: {} })
  const pointer = readFileSync(join(out, 'registry/v1/current.json'))
  for (const name of ['bad-signature', 'wrong-key', 'bad-digest', 'expired', 'rollback']) {
    const trust = snapshot(temp, name)
    assert.throws(() => build({ out, trust, env: {} }), name)
    assert.deepEqual(readFileSync(join(out, 'registry/v1/current.json')), pointer)
  }
  const trust = snapshot(temp, 'governed')
  build({ out, trust, env: {} })
  assert.throws(() => build({ out, env: {} }), /rollback/)
  const file = join(trust.root, 'current.json')
  writeFileSync(file, readFileSync(file, 'utf8').replace('{', '{"sequence":43,'))
  assert.throws(() => readSnapshot(trust, kinds, () => {}), /Duplicate/)
})

test('bilingual copy, platform, search, filters, pins and localized sorting', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  const root = inputs({}).root
  const revision = json(join(root, 'current.json')).revision
  const cards = json(join(root, 'snapshots', revision, 'idea/index.json')).items
  const search = (params, locale = 'en') => filterCards(cards, new URLSearchParams(params), locale, {})
  assert.equal(search('q=读书笔记')[0].id, 'idea/ideas/reading-notes')
  assert.equal(search('q=learning', 'zh-CN').length, 1)
  assert.equal(search('q=工作')[0].id, 'idea/ideas/weekly-report')
  assert.equal(search('tag=work&q=notes').length, 0)
  assert.equal(search('q=COMMUNITY&sort=name')[0].copy.en.title, 'Reading notes')
  cards[1].pin = 1
  assert.equal(search('')[0].pin, 1)
  assert(!compatible(['darwin'], 'linux'))
  assert(!compatible(['!win32'], 'win32'))
  assert(compatible(['!win32'], 'linux'))
})

test('preview extraction rejects missing, truncated and oversized ZIP members', async () => {
  const objects = join(inputs({}).root, 'objects')
  const bytes = readFileSync(join(objects, readdirSync(objects).find(name => name.startsWith('f404'))))
  assert.equal(JSON.parse(await member(bytes, 'theme.json', 65536).then(raw => Buffer.from(raw))).kind, 'theme')
  await assert.rejects(member(bytes, 'theme.json', 1))
  await assert.rejects(member(bytes, 'absent.json', 65536))
  await assert.rejects(member(bytes.subarray(0, 70), 'theme.json', 65536))
})
