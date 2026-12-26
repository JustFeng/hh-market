import assert from 'node:assert/strict'
import test from 'node:test'
import en from '../ui/locales/en.json' with { type: 'json' }
import zh from '../ui/locales/zh-CN.json' with { type: 'json' }
import { launch, sandbox } from './support.ts'

test('bilingual login and console pages expose the same controls and serve only UI assets', async t => {
  const box = sandbox()
  t.after(box.cleanup)
  const app = await launch(box)
  t.after(app.close)
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const [locale, prefix, text] of [['en', '', en], ['zh-CN', '/zh', zh]] as const) {
    const home = prefix + '/admin/'
    for (const path of [home, home + 'login/']) {
      const { body, headers, status } = await app.call('GET', path)
      assert.equal(status, 200)
      assert.equal(headers['cache-control'], 'no-store')
      assert(body.includes('lang="' + locale + '"'))
      assert(!body.includes(box.token))
      if (path === home) {
        for (const key of ['runs', 'items', 'stats'] as const) assert(body.includes('>' + text[key] + '</a>'))
      } else {
        assert(body.includes('type="password"') && body.includes('>' + text.login + '</button>'))
      }
    }
  }
  for (const file of ['app.js', 'theme.js', 'admin.css']) {
    assert.equal((await app.call('GET', '/admin/' + file)).status, 200)
  }
  for (const file of ['admin.json', 'stats.sqlite', 'api/index.ts', '../admin.json', 'ui/pages.ts']) {
    assert.notEqual((await app.call('GET', '/admin/' + file)).status, 200)
  }
})
