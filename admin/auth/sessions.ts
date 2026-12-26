import { timingSafeEqual } from 'node:crypto'
import { credentials, secret, sha256 } from './config.ts'
import { ApiError } from '../api/errors.ts'

const cookieName = '__Host-market_session'
const lifetime = 1800
const capacity = 1024
const sessionId = /^[A-Za-z0-9_-]{43}$/
type Session = { generation: string; expires: number; csrfToken: string }
type Failure = { count: number; retry: number; expires: number }

function equal(a: string, b: string) {
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

function describe({ expires, csrfToken }: Session) {
  return { expiresAt: new Date(expires).toISOString(), csrfToken }
}

export function cookie(value = '') {
  return `${cookieName}=${value}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${value ? lifetime : 0}`
}

export function createSessions(directory: string, clock: () => number) {
  const sessions = new Map<string, Session>()
  const failures = new Map<string, Failure>()
  let generation = ''

  function refresh() {
    const config = credentials(directory)
    const next = config ? sha256(`${config.version}:${config.sha256}`) : ''
    if (generation !== next) {
      sessions.clear()
      generation = next
    }
    return config
  }

  function login(source: string, token: string) {
    const now = clock()
    for (const [key, entry] of failures) if (entry.expires <= now) failures.delete(key)
    const attempt = failures.get(source)
    if (attempt && attempt.retry > now) throw new ApiError(429, Math.ceil((attempt.retry - now) / 1000))
    if (!attempt && failures.size >= capacity) throw new ApiError(429, 60)
    const config = refresh()
    if (!config || !equal(sha256(token), config.sha256) || !sessionId.test(token)) {
      const count = (attempt?.count ?? 0) + 1
      const wait = count < 3 ? 0 : Math.min(60, 2 ** (count - 3))
      failures.set(source, { count, retry: now + wait * 1000, expires: now + 300_000 })
      throw new ApiError(401)
    }
    failures.delete(source)
    if (sessions.size >= capacity) sessions.delete(sessions.keys().next().value!)
    const id = secret()
    const session = { generation, expires: now + lifetime * 1000, csrfToken: secret() }
    sessions.set(sha256(id), session)
    return { cookie: cookie(id), body: describe(session) }
  }

  function authorize(header: string | undefined, write: boolean, csrf: string | undefined) {
    const matches = (header ?? '').split(';').map(part => part.trim())
      .filter(part => part.startsWith(cookieName + '='))
    const id = matches[0]?.slice(cookieName.length + 1)
    if (matches.length !== 1 || !id || !sessionId.test(id)) throw new ApiError(401)
    const key = sha256(id)
    refresh()
    const session = sessions.get(key)
    if (!session || session.generation !== generation || session.expires <= clock()) {
      sessions.delete(key)
      throw new ApiError(401)
    }
    if (write && (!csrf || !equal(sha256(csrf), sha256(session.csrfToken)))) throw new ApiError(403)
    return { body: describe(session), revoke: () => sessions.delete(key) }
  }

  return { login, authorize }
}
