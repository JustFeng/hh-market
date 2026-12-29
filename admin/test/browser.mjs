// Run against an installed Playwright and a local Chrome binary, outside the dependency lock.
import assert from 'node:assert/strict'
import { launch, sandbox } from './support.ts'
import { standalone } from '../api/standalone.ts'
import fixture from '../../contracts/v1/fixtures/stats.json' with { type: 'json' }
import en from '../ui/locales/en.json' with { type: 'json' }
import zh from '../ui/locales/zh-CN.json' with { type: 'json' }

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
delete process.env.ADMIN_TOKEN_SHA256
const { catalog } = standalone()
const published = catalog.isPublished
const earlier = { ...fixture.events[0], version: '1.2.2' }
catalog.isPublished = async (id, version) => (id === earlier.id && version === earlier.version) || published(id, version)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  await exercise(en, '/admin/', 1280, 840)
  await exercise(zh, '/zh/admin/', 390, 844)
} finally {
  await browser.close()
}

async function exercise(text, home, width, height) {
  const box = sandbox()
  const app = await launch(box, { catalog })
  try {
    for (const event of [...fixture.events, earlier]) assert.equal((await app.call('POST', 'stats/events', event)).status, 204)
    const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width, height }, locale: text === en ? 'en-US' : 'zh-CN', colorScheme: 'light' })
    const issues = []
    page.setDefaultTimeout(5000)
    page.on('pageerror', error => issues.push(error.message))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) issues.push(message.text())
    })
    const find = selector => page.locator(selector)
    const click = button => page.getByRole('button', { name: button, exact: true }).click()
    async function check(view) {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), view)
      assert(!await find('vite-error-overlay, nextjs-portal').count())
      assert.deepEqual(issues, [])
      if (process.env.ADMIN_SCREEN_DIR) {
        await page.screenshot({ path: process.env.ADMIN_SCREEN_DIR + '/' + width + '-' + view + '.png' })
      }
    }
    await page.goto(app.origin + home + 'login/')
    assert.equal(await page.title(), text.login + ' · hi harness')
    const shared = Boolean(await find('#shell').getAttribute('data-module'))
    const theme = find(shared ? '.hh-theme' : '#theme')
    await theme.waitFor()
    await check('login')
    await find('input[name=token]').fill(box.token)
    await click(text.login)
    await page.waitForURL(app.origin + home)
    await find('details').first().waitFor()
    assert.equal(await page.title(), text.admin + ' · hi harness')
    await find('summary').first().click()
    await check('runs')
    await click(text.check)
    await find('#notice').filter({ hasText: text.sent }).waitFor()
    await find('a[href="#items"]').click()
    await find('article').first().waitFor()
    await find('select[name=sourceId]').selectOption('ideas')
    await find('select[name=kind]').selectOption('idea')
    await click(text.filter)
    await page.waitForFunction(() => document.querySelectorAll('article').length === 2)
    await check('items')
    const size = find('[name=pageSize]')
    await size.selectOption('1')
    await page.waitForFunction(() => document.querySelectorAll('article').length === 1)
    const firstId = await find('article strong').textContent()
    assert(await page.getByRole('button', { name: text.previous }).isDisabled())
    await click(text.next)
    await page.waitForFunction(id => {
      const node = document.querySelector('article strong')
      return node && node.textContent !== id
    }, firstId)
    assert(await page.getByRole('button', { name: text.next }).isDisabled())
    const positions = await find('.pagination button').evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().top))
    assert.equal(positions[0], positions[1])
    await check('items-page-2')
    await click(text.previous)
    await page.waitForFunction(id => document.querySelector('article strong')?.textContent === id, firstId)
    await size.selectOption('30')
    await page.waitForFunction(() => document.querySelectorAll('article').length === 2)
    const first = find('article').first()
    for (const [action, expected] of [['hide', text.hidden], ['withdraw', text.withdrawn], ['restore', text.normal],
      ['pin', text.pin + ' 1'], ['unpin', text.normal]]) {
      await first.getByRole('button').click()
      await find('select[name=action]').selectOption(action)
      await find('textarea').fill('Review catalog policy')
      if (action === 'hide') await check('confirm')
      const response = page.waitForResponse(r => r.request().method() === 'PUT')
      await click(text.confirm)
      assert.equal((await response).status(), 202)
      await first.filter({ hasText: expected }).waitFor()
      await first.getByText(text.awaiting, { exact: true }).waitFor()
      if (action === 'unpin') assert(!(await first.innerText()).includes(text.pin + ' 1'))
    }
    await theme.click()
    assert.equal(await find('html').getAttribute('data-theme'), 'dark')
    await click(text.filter)
    await first.waitFor()
    await check('dark')
    await find('a[href="#stats"]').click()
    await find('tbody tr').first().waitFor()
    assert.equal(await find('tbody tr').count(), 5)
    await check('stats')
    await find('select[name=kind]').selectOption('plugin')
    await click(text.filter)
    await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 3)
    assert.equal(await find('tr.total td').nth(3).textContent(), '2')
    assert((await find('tbody').innerText()).includes('1.2.3'))
    await find(shared ? '.hh-language' : '#locale').click()
    await find('tbody tr').first().waitFor()
    assert.equal(await find('html').getAttribute('lang'), text === en ? 'zh-CN' : 'en')
    assert.equal(await find('html').getAttribute('data-theme'), 'dark')
    assert.equal(await page.evaluate(() => Object.keys(localStorage).join()), 'hi-harness-theme')
    await find('#logout').click()
    await find('#login').waitFor()
    assert.deepEqual(issues, [])
    await page.close()
    console.log('Passed', home, width, height)
  } finally {
    await app.close()
    box.cleanup()
  }
}
