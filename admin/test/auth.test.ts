import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { secret, sha256 } from '../auth/config.ts'
import { createSessions } from '../auth/sessions.ts'
import { launch, sandbox } from './support.ts'

delete process.env.ADMIN_TOKEN_SHA256

// Use a real pseudo-terminal without including the credential in test output or command arguments.
function cli(root: string, command: string, tty = true) {
  const program = [process.execPath, '--experimental-strip-types', join(import.meta.dirname, '../cli/token.ts'), command]
  const pty = `
import os, pty, sys
status = pty.spawn(sys.argv[1:])
sys.exit(os.waitstatus_to_exitcode(status))
`
  const result = spawnSync(tty ? 'python3' : program[0]!, tty ? ['-c', pty, ...program] : program.slice(1), {
    encoding: 'utf8', timeout: 15000, env: { ...process.env, XDG_CONFIG_HOME: root },
  })
  const lines = result.stdout.trim().split(/\r?\n/)
  return { success: result.status === 0, tokens: lines.filter(line => /^[A-Za-z0-9_-]{43}$/.test(line)) }
}

test('CLI refuses pipes and overwrite, stores a digest privately and rotates live sessions', async t => {
  const box = sandbox()
  t.after(box.cleanup)
  const path = join(box.directory, 'admin.json')
  unlinkSync(path)
  const app = await launch(box)
  t.after(app.close)
  assert.equal((await app.call('POST', 'session', { token: secret() })).status, 401)
  assert.equal(cli(box.root, 'init', false).success, false)
  assert.equal(cli(box.root, 'rotate').success, false)
  const init = cli(box.root, 'init')
  assert(init.success && init.tokens.length === 1)
  const token = init.tokens[0]!
  assert.equal(Buffer.from(token, 'base64url').length, 32)
  const read = () => JSON.parse(readFileSync(path, 'utf8'))
  assert.deepEqual(read(), { version: 1, sha256: sha256(token) })
  assert.equal(statSync(box.directory).mode & 0o777, 0o700)
  assert.equal(statSync(path).mode & 0o777, 0o600)
  const again = cli(box.root, 'init')
  assert(!again.success && !again.tokens.length)
  const old = await app.login(token)
  const change = cli(box.root, 'rotate')
  assert(change.success && change.tokens.length === 1 && token !== change.tokens[0])
  assert.deepEqual(read(), { version: 2, sha256: sha256(change.tokens[0]!) })
  assert.equal((await app.call('GET', 'session', undefined, old)).status, 401)
  assert.equal((await app.call('POST', 'session', { token })).status, 401)
  const fresh = await app.login(change.tokens[0])
  const external = secret()
  process.env.ADMIN_TOKEN_SHA256 = sha256(external)
  try {
    assert.equal((await app.call('GET', 'session', undefined, fresh)).status, 401)
    const envSession = await app.login(external)
    process.env.ADMIN_TOKEN_SHA256 = 'invalid'
    assert.equal((await app.call('GET', 'session', undefined, envSession)).status, 401)
    assert.equal((await app.call('POST', 'session', { token: change.tokens[0] })).status, 401)
  } finally {
    delete process.env.ADMIN_TOKEN_SHA256
  }
})

test('login backoff, absolute expiry, strict cookie and logout', async t => {
  const box = sandbox()
  t.after(box.cleanup)
  let time = Date.now()
  const app = await launch(box, { now: () => time })
  t.after(app.close)
  const { call } = app
  for (let i = 0; i < 3; i++) {
    const response = await call('POST', 'session', { token: secret() })
    assert.equal(response.status, 401)
    assert.equal(response.headers['cache-control'], 'no-store')
    assert.equal(response.body.error.code, 'unauthenticated')
  }
  const blocked = await call('POST', 'session', { token: box.token }, { 'x-forwarded-for': 'anything' })
  assert.equal(blocked.status, 429)
  assert.equal(blocked.headers['retry-after'], '1')
  time += 1000
  const response = await call('POST', 'session', { token: box.token })
  const cookie = response.headers['set-cookie']![0]!
  assert(/^__Host-market_session=[A-Za-z0-9_-]{43}; Secure; HttpOnly; SameSite=Strict; Path=\/; Max-Age=1800$/.test(cookie))
  assert.equal(Date.parse(response.body.expiresAt), time + 1800_000)
  const session = { cookie: cookie.split(';')[0]! }
  time += 1799_999
  const before = await call('GET', 'session', undefined, session)
  assert(before.status === 200 && before.body.csrfToken === response.body.csrfToken)
  time++
  assert.equal((await call('GET', 'session', undefined, session)).status, 401)
  const second = await app.login()
  assert.equal((await call('DELETE', 'session', undefined, { cookie: second.cookie })).status, 403)
  const logout = await call('DELETE', 'session', undefined, second)
  assert.equal(logout.status, 204)
  assert.match(logout.headers['set-cookie']![0]!, /Max-Age=0$/)
  assert.equal((await call('GET', 'session', undefined, second)).status, 401)
})

test('bounded sessions evict the oldest and failures are isolated by source', () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-session-'))
  const value = secret()
  process.env.ADMIN_TOKEN_SHA256 = sha256(value)
  try {
    const auth = createSessions(dir, Date.now)
    for (let n = 0; n < 3; n++) assert.throws(() => auth.login('one', secret()), /unauthenticated/)
    assert.throws(() => auth.login('one', value), /rate_limited/)
    const first = auth.login('two', value)
    for (let n = 0; n < 1024; n++) auth.login('two', value)
    assert.throws(() => auth.authorize(first.cookie, false, undefined), /unauthenticated/)
  } finally {
    rmSync(dir, { recursive: true })
    delete process.env.ADMIN_TOKEN_SHA256
  }
})
