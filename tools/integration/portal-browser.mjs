import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { X509Certificate, createHash } from 'node:crypto'
import { startService } from '../demo/service.ts'
import { git, sample, sampleConfig, sandbox } from '../../core/tests/fixtures.ts'
import { messages } from '../../web/locales/market.js'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core')

test('real signed catalog serves four categories and every card and detail offers a safe import', async t => {
  const box = sandbox(t)
  for (const name of Object.keys(process.env))
    if (name.startsWith('HH_MARKET_') && name !== 'HH_MARKET_SOURCES') delete process.env[name]
  Object.assign(process.env, {
    HH_MARKET_CONFIG: sampleConfig,
    HH_MARKET_HOME: box.home, HH_MARKET_OFFLINE: '1', HH_MARKET_GOVERNANCE_REPO: box.governanceRepo,
    XDG_CONFIG_HOME: join(box.root, 'config'),
  })
  const service = await startService({ mode: 'hub', layout: 'unified' })
  try {
    const { certificate, sites, revision } = service.describe()
    const origin = sites[0].origin
    const key = new X509Certificate(readFileSync(certificate)).publicKey.export({ type: 'spki', format: 'der' })
    const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL ?? 'chrome',
      args: ['--ignore-certificate-errors-spki-list=' + createHash('sha256').update(key).digest('base64')] })
    t.after(() => browser.close())
    const page = await browser.newPage({ reducedMotion: 'reduce' })
    page.setDefaultTimeout(6000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) errors.push(message.text())
    })
    page.on('request', request => {
      if (request.url().includes('/stats/events')) errors.push('Unexpected download report')
    })
    await page.addInitScript(() => {
      // Exercise the link and feedback without delegating to an installed desktop app.
      document.addEventListener('click', event => {
        const link = event.target.closest('a.import')
        if (link) {
          window.attempt = link.href
          event.preventDefault()
        }
      })
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
        if (window.denyCopy) throw new Error('denied')
        window.copied = text
      } } })
    })
    const source = origin + '/registry/v1/current.json'
    const commit = git(sample.paths.plugins, 'rev-parse', 'main')
    const screenshot = async name => {
      if (process.env.MARKET_SCREEN_DIR) await page.screenshot({
        path: join(process.env.MARKET_SCREEN_DIR, name + '.png'), animations: 'disabled',
      })
    }
    let attempts = 0
    for (const [locale, t] of Object.entries(messages)) {
      const zh = locale === 'zh-CN'
      const home = origin + (zh ? '/zh' : '') + '/market/'
      await page.setViewportSize(zh ? { width: 390, height: 844 } : { width: 1280, height: 900 })
      await page.goto(home + '?source=javascript%3Aalert(1)&id=forged&kind=pet')
      await page.locator('.card').first().waitFor()
      assert.match(await page.title(), /hi harness/)
      assert.equal(new URL(page.url()).pathname, new URL(home).pathname)
      assert.equal(await page.locator('.card').count(), 6)
      await page.evaluate(() => document.fonts.ready)
      await screenshot(locale + '-home')
      const ids = await page.locator('.card').evaluateAll(nodes => nodes.map(node => node.dataset.focus))
      assert.deepEqual([...new Set(ids.map(id => id.split('/')[0]))].sort(), ['idea', 'pet', 'plugin', 'theme'])
      const pointer = await page.evaluate(async url => (await fetch(url)).json(), source)
      assert.equal(pointer.revision, revision)
      const verify = async (container, expected) => {
        const link = container.getByRole('link', { name: t.importItem, exact: true })
        assert.equal(await link.getAttribute('href'), expected)
        await page.evaluate(() => { window.attempt = window.copied = null })
        await link.click()
        assert.equal(await page.evaluate(() => window.attempt), expected)
        await container.getByText(t.importHelp, { exact: true }).waitFor()
        await container.getByRole('button', { name: t.copyLink }).click()
        assert.equal(await page.evaluate(() => window.copied), expected)
        assert.equal(await page.locator('vite-error-overlay, nextjs-portal').count(), 0)
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        attempts++
      }
      for (const id of ids) {
        const [kind, directory, slug] = id.split('/')
        const expected = 'hiharness://market/import?' + new URLSearchParams({ kind, id, source })
        const card = page.locator('.card[data-focus="' + id + '"]')
        const entry = page.locator('.market-entry').filter({ has: card })
        await verify(entry, expected)
        await card.click()
        const detail = page.locator('.detail')
        await detail.waitFor()
        const path = directory + '/items/' + slug + '/market.json'
        assert.equal(await detail.locator('a[rel=noreferrer]').getAttribute('href'),
          'https://github.com/JustFeng/hh-market-catalog/blob/' + commit + '/' + path)
        await verify(detail, expected)
        if (kind === 'plugin') {
          await page.evaluate(() => { window.denyCopy = true })
          await detail.getByRole('button', { name: t.copyLink }).click()
          assert.equal(await detail.locator('.import-help input:visible').inputValue(), expected)
          await page.evaluate(() => { window.denyCopy = false })
          await screenshot(locale + '-fallback')
        }
        await page.locator('.back').click()
        await card.waitFor()
      }
      await page.goto(home + '?pageSize=3')
      await page.getByRole('button', { name: t.next, exact: true }).click()
      assert.equal(await page.locator('.card').count(), 3)
      assert.equal(new URL(page.url()).searchParams.get('page'), '2')
      await page.locator('.pagination').scrollIntoViewIfNeeded()
      await screenshot(locale + '-page-2')
      assert.deepEqual(errors, [])
    }
    assert.equal(attempts, 24)
    console.log({ origin, commit, revision, attempts, errors })
  } finally {
    await service.close()
  }
})
