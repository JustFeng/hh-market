import { execFile } from 'node:child_process'
import { devNull, networkInterfaces } from 'node:os'
import { lookup, lookupService } from 'node:dns/promises'
import { promisify } from 'node:util'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createSyncEngine, type SyncEngine } from '../../core/index.ts'
import { requireValue, MarketError } from '../../core/model.ts'
import { atomic, optional, saveJson } from '../../core/files.ts'
import { branchHead, resolveRef, headCommit } from '../../core/sources/git.ts'
import { loopback } from '../../core/sources/registry.ts'
import { openSource, sourcePins } from '../../core/sources/tree.ts'
import { locked } from '../../core/queue.ts'
import { project } from '../../core/verify/inputs.ts'
import { configuredClient } from './client.ts'

const exec = promisify(execFile)
export function tlsFiles(home: string) {
  const cert = process.env.HH_MARKET_TLS_CERT
  const key = process.env.HH_MARKET_TLS_KEY
  requireValue(Boolean(cert) === Boolean(key), 'incomplete_tls_config')
  return {
    cert: cert ? resolve(cert) : join(home, 'keys', 'demo.crt'),
    key: key ? resolve(key) : join(home, 'keys', 'demo.key'),
  }
}

async function provisionTls(home: string) {
  const files = tlsFiles(home)
  // Cookies ignore port numbers. Use a distinct, OS-verified loopback name for the admin origin.
  const host = loopback()
  const { hostname: adminHost } = await lookupService(host, 443)
  requireValue(/^[a-z][a-z0-9-]{0,62}$/i.test(adminHost), 'missing_loopback_name')
  const addresses = await lookup(adminHost, { all: true })
  const local = Object.values(networkInterfaces())
    .flat()
    .filter((a) => a?.internal)
    .map((a) => a!.address)
  requireValue(
    addresses.length && addresses.every((a) => local.includes(a.address)),
    'unsafe_admin_origin',
  )
  let cert = await optional(files.cert)
  let key = await optional(files.key)
  if (
    !process.env.HH_MARKET_TLS_CERT &&
    (!cert ||
      !key ||
      !new X509Certificate(cert).checkHost(adminHost) ||
      Date.parse(new X509Certificate(cert).validTo) <= Date.now() + 60000)
  ) {
    const dir = await mkdtemp(join(home, 'keys', 'certificate-'))
    try {
      const cnf = join(dir, 'config.cnf')
      await writeFile(
        cnf,
        [
          '[req]',
          'prompt = no',
          'distinguished_name = name',
          'x509_extensions = extensions',
          '[name]',
          'CN = Market demo',
          '[extensions]',
          'basicConstraints = critical,CA:FALSE',
          'keyUsage = critical,digitalSignature,keyEncipherment',
          'extendedKeyUsage = serverAuth',
          'subjectAltName = IP:' + host + ',DNS:' + adminHost,
        ].join('\n'),
      )
      await exec(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-sha256',
          '-nodes',
          '-days',
          '7',
          '-config',
          cnf,
          '-keyout',
          join(dir, 'key'),
          '-out',
          join(dir, 'cert'),
        ],
        { timeout: 30000 },
      )
      cert = await readFile(join(dir, 'cert'))
      key = await readFile(join(dir, 'key'))
      await atomic(files.key, key)
      await atomic(files.cert, cert)
    } catch {
      throw new MarketError('tls_generation_failed')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  requireValue(cert && key, 'missing_tls_files')
  const leaf = new X509Certificate(cert)
  requireValue(
    leaf.checkPrivateKey(createPrivateKey(key)) &&
      Date.parse(leaf.validFrom) <= Date.now() &&
      Date.parse(leaf.validTo) > Date.now() &&
      leaf.checkIP(host) &&
      leaf.checkHost(adminHost),
    'invalid_tls_identity',
  )
  return {
    certificate: files.cert,
    fingerprint: leaf.fingerprint256,
    adminHost,
    adminAddress: addresses[0]!.address,
  }
}

export async function prepare(engine: SyncEngine = createSyncEngine()) {
  const s = engine.config
  const trust = await engine.prepare()
  const commits: Record<string, string> = {}
  const pins = sourcePins(s)
  for (const source of s.sources)
    commits[source.sourceId] = (await openSource(s, source, undefined, undefined, pins)).commit
  const governance = await branchHead(s.governanceRepo, s.governanceRef)
  const platform = await headCommit(project)
  if (s.governanceRef === 'refs/heads/governance') {
    // A newly cloned platform may have only the remote-tracking governance ref.
    try {
      await resolveRef(s.governanceRepo, s.governanceRef)
    } catch {
      requireValue(
        (await resolveRef(s.governanceRepo, 'refs/remotes/origin/governance')) === governance,
        'missing_governance',
      )
      await exec('git', [
        '-c',
        'core.hooksPath=' + devNull,
        '-C',
        s.governanceRepo,
        'update-ref',
        s.governanceRef,
        governance,
        '',
      ])
    }
  }
  const tls = await locked(s, 'publish', () => provisionTls(s.home))
  await mkdir(join(s.home, 'client'), { recursive: true, mode: 0o700 })
  const client = await configuredClient()
  const result = {
    platform,
    governance,
    commits,
    ...trust,
    ...tls,
    ...(client && { clientCommit: client.commit }),
  }
  await saveJson(join(s.privateDir, 'prepared.json'), result)
  return result
}
