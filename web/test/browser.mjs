import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../build.mjs'
import { kinds } from '../portal/routes.js'
import { messages } from '../locales/market.js'
import { temporary, snapshot, vectors, defaults } from './support.mjs'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core')
const origin = 'https://market.example.org'
let browser
before(async () => { browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL ?? 'chrome' }) })
after(async () => browser?.close())

// Serve only the build under test, on an intercepted secure origin. No external requests.
async function portal(test, options = {}) {
  const temp = temporary(test)
  const { out } = build({
    env: options.env ?? {}, config: options.config, out: join(temp, 'site'),
    trust: options.governed ? snapshot(temp, 'governed') : undefined,
  })
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' })
  page.setDefaultTimeout(4500)
  const errors = []
  const requests = []
  const reports = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type()) && !options.networkErrors) errors.push(message.text())
  })
  test.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) {
      errors.push('Unexpected outbound request')
      return route.abort()
    }
    requests.push(url.pathname)
    if (url.pathname === '/api/v1/stats/events') {
      reports.push(request.postDataJSON())
      assert.equal(request.method(), 'POST')
      assert.equal(request.headers().cookie, undefined)
      assert.equal(request.headers().referer, undefined)
      return route.abort()
    }
    const file = join(out, url.pathname, url.pathname.endsWith('/') ? 'index.html' : '')
    return route.fulfill({ path: file })
  })
  async function open(path) {
    await page.goto(origin + path)
    await page.locator('main:not([aria-busy]) h1').waitFor()
    assert.equal(page.url(), origin + path)
    assert.match(await page.title(), /hi harness/)
    assert.doesNotMatch(await page.locator('body').innerText(), /false|undefined|NaN|ReferenceError/)
  }
  return { page, open, requests, reports }
}

async function layout(page) {
  await page.evaluate(() => document.fonts.ready)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  assert(await page.locator('h1').innerText())
}

test('hub, localized search, filters, back, focus, scroll and theme persistence', async t => {
  const { page, open, requests } = await portal(t)
  await open('/market/')
  assert.equal(await page.locator('.card').count(), 6)
  assert.equal(await page.locator('.markets a').count(), 5)
  assert.equal(await page.locator('.showcase img').count(), 4)
  assert.deepEqual(await page.locator('.showcase small').allTextContents(), ['2 items', '1 item', '2 items', '1 item'])
  assert((await page.locator('.hero img').getAttribute('src')).endsWith('/market-hero-hi.png'))
  assert(!requests.some(path => path.includes('/items/')))
  await page.getByRole('searchbox').fill('周报')
  assert.equal(await page.locator('.card h2').innerText(), 'Weekly report')
  await page.selectOption('[name="tag"]', 'work')
  await page.selectOption('[name="sort"]', 'name')
  await page.locator('.card').press('Enter')
  await page.locator('.draft').waitFor()
  await page.locator('.hh-language').click()
  await page.getByText('内置点子', { exact: true }).waitFor()
  assert.equal(await page.locator('.draft').innerText(), 'hh-ideas / weekly-report')
  assert.equal(new URL(page.url()).pathname, '/zh/market/ideas/ideas/weekly-report/')
  await page.locator('.hh-theme').click()
  assert.equal(await page.evaluate(() => localStorage.getItem('hi-harness-theme')), 'dark')
  await page.locator('.back').click()
  await page.locator('.card:focus').waitFor()
  assert.equal(await page.locator('h1').innerText(), messages['zh-CN'].hero)
  assert.equal(await page.getByRole('searchbox').inputValue(), '周报')
  assert.equal(await page.locator('[name=tag]').inputValue(), 'work')
  assert.equal(await page.locator('[name=sort]').inputValue(), 'name')
  await page.getByRole('searchbox').fill('unmatched')
  await page.getByRole('button', { name: '清除筛选' }).click()
  assert.equal(await page.locator('.card').count(), 6)
  await page.setViewportSize({ width: 340, height: 600 })
  await page.evaluate(() => scrollTo(0, 400))
  await page.locator('.hh-language').click()
  await page.getByText('Weekly report', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => scrollY), 400)
  await page.reload()
  await page.locator('.card').first().waitFor()
  assert.equal(await page.getAttribute('html', 'data-theme'), 'dark')
  await layout(page)
})

test('dedicated homes render all four mascots across languages and color schemes', async t => {
  const { page, open } = await portal(t, { env: { PORTAL_MODE: 'multi-home' } })
  for (const kind of kinds) {
    for (const [locale, copy] of Object.entries(messages)) {
      for (const theme of ['light', 'dark']) {
        const prefix = locale === 'en' ? '' : '/zh'
        await page.setViewportSize({ width: theme === 'dark' ? 320 : 1280, height: 760 })
        await open(prefix + '/market/' + kind + 's/?theme=' + theme)
        assert.equal(await page.getAttribute('html', 'data-theme'), theme)
        assert.equal(await page.getAttribute('html', 'lang'), locale)
        assert.equal(await page.locator('h1').innerText(), copy[kind + 's'])
        const img = page.locator('.hero img')
        await img.evaluate(node => node.decode())
        assert.equal(await img.getAttribute('src'), '/assets/market-' + kind + 's-hi.png')
        assert.equal(await img.evaluate(node => node.naturalWidth), 560)
        assert.equal(await page.locator('main nav').count(), 0)
        assert.equal(await page.locator('header .markets a').count(), 4)
        assert.equal(await page.locator('header .markets').isVisible(), false)
        assert(await page.locator('.card').count() >= 1)
        const cards = await page.locator('.card').evaluateAll(nodes => nodes.map(node => node.dataset.focus))
        const links = await page.locator('a.import').evaluateAll(nodes => nodes.map(node => node.href))
        assert.deepEqual(links, cards.map(id => 'hiharness://market/import?' +
          new URLSearchParams({ kind, id, source: origin + '/registry/v1/current.json' })))
        await layout(page)
      }
    }
  }
  await page.locator('.card h2').first().evaluate(node => { node.textContent = 'A'.repeat(300) })
  await layout(page)
})

for (const mode of ['hub', 'multi-home']) {
  for (const split of [false, true]) {
    test(`320px ${split ? 'split' : 'unified'} ${mode} shows all links and search hints`, async t => {
      const config = structuredClone(defaults)
      if (split) {
        config.enabledMarkets = ['pet']
        config.allowedOrigins = ['https://example.org']
        for (const kind of ['idea', 'theme', 'plugin']) {
          config.routes[kind].base = config.allowedOrigins[0] + config.routes[kind].base
        }
      }
      const { page, open } = await portal(t, { config, env: { PORTAL_MODE: mode } })
      await page.setViewportSize({ width: 320, height: 740 })
      for (const prefix of ['', '/zh']) {
        await open(prefix + (mode === 'hub' ? '/market/' : '/market/pets/'))
        await layout(page)
        if (mode === 'multi-home') {
          assert.equal(await page.locator('main nav').count(), 0)
          await page.locator('header summary').click()
        }
        const nav = page.getByRole('navigation')
        assert.equal(await nav.getByRole('link').count(), mode === 'hub' ? 5 : 4)
        assert(await nav.evaluate(node => node.scrollWidth <= node.clientWidth), page.url())
        await layout(page)
        if (mode === 'multi-home') await page.locator('header summary').press('Escape')
        const { text, width } = await page.getByRole('searchbox').evaluate(input => {
          // Chrome reserves part of the input for the native search clear button.
          const hint = getComputedStyle(input, '::placeholder')
          const context = document.createElement('canvas').getContext('2d')
          context.font = hint.font
          return { text: context.measureText(input.placeholder).width, width: parseFloat(hint.width) }
        })
        assert(text > 0 && text <= width, `${page.url()} placeholder needs ${text}px, has ${width}px`)
      }
    })
  }
}

test('the hub opens a filtered category and standalone sites use the header switcher', async t => {
  const hub = await portal(t)
  await hub.open('/market/?theme=dark')
  await hub.page.locator('.explore').click()
  await hub.page.getByRole('searchbox').fill('sky')
  await hub.page.locator('.showcase a[data-kind=theme]').click()
  await hub.page.waitForURL('**/market/themes/**')
  assert.equal(await hub.page.getByRole('searchbox').inputValue(), 'sky')
  await hub.page.locator('.showcase a[data-kind=all]').click()
  await hub.page.waitForURL('**/market/?**')
  assert.equal(await hub.page.getAttribute('html', 'data-theme'), 'dark')

  const { page, open, reports } = await portal(t, { env: { PORTAL_MODE: 'multi-home' } })
  await page.setViewportSize({ width: 1366, height: 850 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async text => { window.saved = text },
    } })
  })
  await open('/ideas/?theme=light')
  await page.getByRole('button', { name: 'Copy draft' }).click()
  const excerpt = await page.locator('.idea-entry', { hasText: 'New chat' }).locator('blockquote').textContent()
  assert.equal(await page.evaluate(() => window.saved), excerpt)
  assert.match(excerpt, /Read the passage/)
  await page.locator('header summary').click()
  await page.locator('header [data-kind=theme]').click()
  const card = page.locator('.card', { hasText: 'Sea glass' })
  const colors = await card.locator('.sample').last().evaluate(node => [
    getComputedStyle(node).backgroundColor, getComputedStyle(node.querySelector('span')).backgroundColor,
  ])
  assert.deepEqual(colors, ['rgb(17, 38, 35)', 'rgb(32, 73, 63)'])
  assert.equal(await card.locator('.sample').count(), 2)
  await page.locator('.hh-theme').click()
  await page.locator('.hh-language').click()
  await page.locator('header summary').click()
  await page.locator('header [data-kind=plugin]').click()
  await page.locator('.package').waitFor()
  assert.equal(new URL(page.url()).pathname, '/zh/market/plugins/')
  assert.equal(await page.getAttribute('html', 'data-theme'), 'dark')
  const text = await page.locator('.package').innerText()
  for (const label of ['@justfeng/hh-demo-clock', 'v1.2.3', 'macOS', 'Windows', 'http:register', '构建已审核']) {
    assert(text.includes(label), label)
  }
  assert.deepEqual(reports, [])
})

test('reduced motion keeps a still poster and enabling motion plays real card frames without downloads', async t => {
  const { page, open, requests, reports } = await portal(t, { env: { PORTAL_MODE: 'multi-home' } })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open('/pets/?theme=dark')
  await page.locator('.card .pet-stage img[src]').evaluate(node => node.decode())
  assert.equal(await page.locator('.card canvas').isVisible(), false)
  assert(!requests.some(path => path.endsWith('.zip')))
  assert.equal(await page.locator('.hero img').evaluate(node => node.getAnimations().length), 0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const canvas = page.locator('.card canvas')
  await canvas.waitFor()
  assert.equal(await canvas.evaluate(node => node.width), 200)
  const first = await canvas.evaluate(node => node.toDataURL())
  await page.waitForFunction(frame => document.querySelector('.card canvas').toDataURL() !== frame, first)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('.card .pet-stage img').waitFor()
  assert.equal(await canvas.isVisible(), false)
  assert.deepEqual(reports, [])
})

test('hosted split retains locale and theme only, standalone hides navigation', async t => {
  const config = structuredClone(defaults)
  config.allowedOrigins = ['https://example.org']
  config.routes.pet = { base: 'https://example.org/market/pets/' }
  config.basePath = '/gallery/'
  const env = { ENABLED_MARKETS: 'idea,theme,plugin' }
  const { page, open, requests } = await portal(t, { env, config })
  await open('/gallery/zh/market/?q=temp&tag=work&sort=name&theme=dark&extra=value')
  const pet = page.locator('[data-kind="pet"]')
  assert.equal(await pet.getAttribute('href'), 'https://example.org/zh/market/pets/?theme=dark')
  await page.locator('.hh-theme').click()
  assert.equal(await pet.getAttribute('href'), 'https://example.org/zh/market/pets/?theme=light')
  assert(!requests.some(path => path.endsWith('/pet/index.json')))
  await open('/gallery/market/?source=https%3A%2F%2Fother.example.org')
  const link = new URL(await page.locator('.import').first().getAttribute('href'))
  assert.equal(link.searchParams.get('source'), origin + '/gallery/registry/v1/current.json')
  const single = await portal(t, { env: { ENABLED_MARKETS: 'pet', SHOW_CROSS_NAV: 'false',
    PORTAL_MODE: 'multi-home' } })
  await single.open('/market/pets/')
  assert.equal(await single.page.locator('nav').count(), 0)
  assert.equal(await single.page.locator('.card').count(), 1)
  assert.deepEqual(single.requests.filter(p => p.endsWith('/index.json')).map(p => p.split('/').at(-2)), ['pet'])
})

test('direct links and handoff text for every kind, safe themes and clipboard failure', async t => {
  const { page, open, reports } = await portal(t)
  await page.setViewportSize({ width: 320, height: 680 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async text => { window.saved = text },
    } })
  })
  for (const { ref, url } of vectors.accepted.slice(0, 6)) {
    await open('/market/' + ref.kind + 's/' + ref.source + '/' + ref.slug + '/')
    assert.equal(await page.locator('.import-help a').getAttribute('href'), url)
    const link = new URL(await page.locator('.primary').getAttribute('href'))
    assert.equal(link.protocol, 'hiharness:')
    assert.equal(link.host + link.pathname, 'market/import')
    assert.deepEqual([...link.searchParams], [['kind', ref.kind],
      ['id', [ref.kind, ref.source, ref.slug].join('/')], ['source', origin + '/registry/v1/current.json']])
    const fallback = page.locator('.actions > button')
    assert(await fallback.isVisible())
    if (ref.kind === 'theme') {
      await page.locator('.sample').first().waitFor()
      assert.equal(await page.locator('.sample').count(), 2)
      const color = await page.locator('.sample').last().evaluate(node => getComputedStyle(node).backgroundColor)
      assert.equal(color, ref.slug === 'sea-glass' ? 'rgb(17, 38, 35)' : 'rgb(17, 29, 45)')
    }
    if (ref.kind === 'plugin' || ref.kind === 'idea') {
      await fallback.click()
      const expected = ref.kind === 'plugin' ? 'hh install @justfeng/hh-demo-clock@1.2.3'
        : await page.locator('.draft').textContent()
      assert.equal(await page.evaluate(() => window.saved), expected)
    }
    await layout(page)
  }
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error() } })
  await page.locator('.actions > button').click()
  await page.getByText(messages.en.denied).waitFor()
  assert.deepEqual(reports, [])
})

test('numbered pages preserve search and detail navigation, resetting on filter or category changes', async t => {
  for (const mode of ['hub', 'multi-home']) {
    const { page, open } = await portal(t, { env: { PORTAL_MODE: mode } })
    await open('/market/ideas/?pageSize=1&q=Community')
    const previous = page.getByRole('button', { name: 'Previous', exact: true })
    const next = page.getByRole('button', { name: 'Next', exact: true })
    assert(await previous.isDisabled())
    const first = await page.locator('.card').getAttribute('data-focus')
    await next.click()
    assert(await next.isDisabled())
    const second = await page.locator('.card').getAttribute('data-focus')
    assert.notEqual(first, second)
    assert.equal(new URL(page.url()).searchParams.get('page'), '2')
    await page.locator('.card').click()
    await page.locator('.back').click()
    await page.locator('.card:focus').waitFor()
    assert.equal(await page.locator('.card').getAttribute('data-focus'), second)
    await previous.click()
    assert.equal(await page.locator('.card').getAttribute('data-focus'), first)
    await next.click()
    await page.getByRole('searchbox').fill('读书笔记')
    assert.equal(await page.locator('.card h2').innerText(), 'Reading notes')
    assert.equal(new URL(page.url()).searchParams.has('page'), false)
    await page.getByRole('searchbox').fill('')
    await next.click()
    if (mode === 'multi-home') await page.locator('header summary').click()
    await page.locator('a[data-kind=theme]').click()
    await page.waitForURL('**/market/themes/**')
    assert.equal(new URL(page.url()).searchParams.has('page'), false)
    await page.locator('.card[data-category=theme]').first().waitFor()
    await page.locator('[name=pageSize]').selectOption('6')
    assert.equal(await page.locator('.card').count(), 2)
    await layout(page)
  }
})

test('verified pet frames, reduced motion and full ZIP download despite offline reporting', async t => {
  const { page, open, reports } = await portal(t, { networkErrors: true })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open('/market/pets/pets/demo-pet/')
  await page.getByRole('button', { name: 'Show next frame' }).click()
  await page.locator('canvas:visible').waitFor()
  assert.equal(await page.locator('canvas').evaluate(node => node.width), 200)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.getByRole('button', { name: 'Play greeting' }).click()
  await page.getByRole('button', { name: 'Stop' }).click()
  assert(await page.locator('.pet-stage img').isVisible())
  assert.deepEqual(reports, [])
  await page.context().addCookies([{ name: 'session', value: 'test', url: origin }])
  const done = page.waitForEvent('download')
  const report = page.waitForRequest('**/api/v1/stats/events')
  await page.getByRole('button', { name: 'Download ZIP' }).click()
  const download = await done
  const bytes = readFileSync(await download.path())
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'b374f74f01104c6ae18f6224493444f524b416d280910cd6cc16f49c1714c928')
  await report
  assert.deepEqual(reports, [{ id: 'pet/pets/demo-pet', version: '1.0.0', event: 'download' }])
  await page.getByText('Download started').waitFor()
})

test('governance hides, withdraws and restricts without breaking direct visits', async t => {
  const { page, open } = await portal(t, { governed: true })
  await open('/market/')
  assert.equal(await page.locator('.card').count(), 4)
  assert.equal(await page.locator('.market-entry button.import:disabled').count(), 1)
  assert.equal(await page.locator('.market-entry a.import').count(), 3)
  assert.equal(await page.locator('.card', { hasText: 'Reading notes' }).count(), 0)
  await open('/market/ideas/ideas/reading-notes/')
  assert(await page.locator('.draft').isVisible())
  await open('/zh/market/plugins/plugins/demo-clock/')
  assert.equal(await page.locator('h1').innerText(), messages['zh-CN'].withdrawn)
  assert.equal(await page.locator('.actions').count(), 0)
  await open('/market/themes/themes/demo-theme/')
  assert.equal(await page.locator('.actions button:disabled').count(), 2)
  assert.equal(await page.locator('a.primary').count(), 0)
})

test('loading, system preference, digest error and retry after offline failure', async t => {
  const { page } = await portal(t, { networkErrors: true })
  await page.emulateMedia({ colorScheme: 'dark' })
  let release
  const blocked = new Promise(resolve => { release = resolve })
  await page.route('**/current.json', async route => {
    await blocked
    await route.fulfill({ body: '{}', contentType: 'application/json' })
  }, { times: 1 })
  await page.goto(origin + '/market/', { waitUntil: 'domcontentloaded' })
  await page.getByText('Loading market…').waitFor()
  assert.equal(await page.getAttribute('html', 'data-theme'), 'dark')
  release()
  await page.getByText(messages.en.integrity).waitFor()
  await page.route('**/current.json', route => route.abort(), { times: 1 })
  await page.getByRole('button', { name: 'Reload' }).click()
  await page.getByText(messages.en.failed).waitFor()
  await page.getByRole('button', { name: 'Reload' }).click()
  await page.locator('.card').first().waitFor()
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForSelector('html[data-theme="light"]')
})

test('admin shell callbacks, exact colors and disposal preserve host form state', async t => {
  const { page, open } = await portal(t)
  await open('/market/')
  const result = await page.evaluate(async () => {
    const { mountShell } = await import('/shell/index.js')
    const root = document.createElement('div')
    const input = document.createElement('input')
    root.append(input)
    document.body.append(root)
    input.value = 'draft'
    const events = []
    const dispose = mountShell(root, { locale: 'en', theme: 'light', section: 'admin',
      onLocale: value => events.push(value), onTheme: value => events.push(value) })
    const colors = () => ['paper', 'surface', 'ink', 'soft', 'line', 'accent'].map(name =>
      getComputedStyle(root).getPropertyValue('--' + name).trim())
    const light = colors()
    root.querySelector('.hh-language').click()
    const toggle = root.querySelector('.hh-theme')
    toggle.click()
    const dark = colors()
    const label = root.querySelector('.hh-section').textContent
    dispose()
    toggle.click()
    return { events, light, dark, label, remaining: root.children.length, value: root.firstChild.value }
  })
  assert.deepEqual(result, { events: ['zh-CN', 'dark'], label: '管理后台', remaining: 1, value: 'draft',
    light: ['#fff', '#f9f9fb', '#1c2024', '#60646c', '#d9d9e0', '#0d74ce'],
    dark: ['#111113', '#18191b', '#edeef0', '#b0b4ba', '#363a3f', '#70b8ff'] })
})
