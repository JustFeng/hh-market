import { loopback } from '../api/http.ts'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { createAdmin } from '../api/index.ts'
import { standalone } from '../api/standalone.ts'

const { ADMIN_ORIGIN, ADMIN_GOVERNANCE_REPO, ADMIN_TLS_KEY, ADMIN_TLS_CERT } = process.env
if (!ADMIN_ORIGIN || !ADMIN_GOVERNANCE_REPO || !ADMIN_TLS_KEY || !ADMIN_TLS_CERT) {
  throw Error('Set ADMIN_ORIGIN, ADMIN_GOVERNANCE_REPO, ADMIN_TLS_KEY and ADMIN_TLS_CERT.')
}

const url = new URL(ADMIN_ORIGIN)
const address = loopback()
const app = createAdmin({ origin: ADMIN_ORIGIN, governanceRepo: ADMIN_GOVERNANCE_REPO, ...standalone() })
const server = createServer({ key: readFileSync(ADMIN_TLS_KEY), cert: readFileSync(ADMIN_TLS_CERT) }, app.handle)
server.listen(Number(url.port || 443), address)
server.on('close', app.close)
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
