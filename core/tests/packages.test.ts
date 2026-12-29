import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { readFileSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { create } from 'tar'
import { readSnapshot } from '../index.ts'
import {
  demoReleases,
  startRegistry,
  tarPath,
  loopback,
  closeServer,
  downloadRelease,
} from '../sources/registry.ts'
import { inspectPackage, unpack } from '../verify/package.ts'
import { integrity } from '../verify/inputs.ts'
import { sandbox, sync, read, put, pointer, sample, git, commit } from './fixtures.ts'

const plugins = sample.sources.filter((s) => s.kind === 'plugin')
const build = sample.approvedBuilds[0]!
const name = 'plugin/plugins/demo-clock'

test('fixture registry serves only approved metadata and tarball bytes', async (t) => {
  const service = await startRegistry(await demoReleases(sample))
  t.after(() => service.close())
  const path = service.url + '/' + build.name.replace('/', '%2f')
  assert.equal((await fetch(service.url + '/-/ping')).status, 200)
  assert.equal((await fetch(service.url + '/another-package')).status, 404)
  assert.equal((await fetch(path + '/latest', { method: 'PUT' })).status, 405)
  assert.equal((await fetch(path + '/9.9.9')).status, 404)
  const meta = (await (await fetch(path + '/' + build.version)).json()) as Record<string, any>
  assert.equal(meta.name, build.name)
  assert.equal(meta.dist.tarball, service.url + tarPath(build))
  const bytes = Buffer.from(await (await fetch(meta.dist.tarball)).arrayBuffer())
  assert.equal(integrity(bytes), build.integrity)
  const box = sandbox(t)
  assert.deepEqual(bytes, readFileSync(join(box.source('plugins'), 'plugins', build.file)))
  const e = box.engine({ sources: plugins, registryUrl: service.url })
  const report = await sync(e)
  assert.equal(report.state, 'passed')
  const item = (await readSnapshot(e.config.registry, pointer(e))).records.get(name)?.item
  assert(item?.kind === 'plugin')
  assert.equal(item.data.evidence, 'reviewed-build')
  assert.equal(item.data.codeCommit, build.codeCommit)
  assert.deepEqual(item.data.permissions, ['http:register'])
})

test('SRI mismatch revokes a previously approved release and blocks rollback resurrection', async (t) => {
  const box = sandbox(t)
  const repo = box.source('plugins')
  const e = box.engine({ sources: plugins })
  const first = await sync(e)
  assert.equal(first.counts.ready, 1)
  const archive = join(repo, 'plugins', build.file)
  const bytes = readFileSync(archive)
  bytes[bytes.length - 1] = 1
  put(archive, bytes)
  commit(repo)
  const risk = await sync(e)
  assert.equal(risk.state, 'partial')
  assert.equal(risk.issues[0]?.code, 'integrity_mismatch')
  assert.equal(risk.counts.withdrawn, 1)
  assert.equal(await e.catalog.isPublished(name, build.version), false)
  const ticket = await e.enqueueRollback(first.revision!, 'rollback-after-rejection')
  await e.waitForRun(ticket.runId)
  const active = await readSnapshot(e.config.registry, pointer(e))
  assert(!active.records.has(name) && active.withdrawn.has(name))
  await e.idle()
})

test('static manifest, UI digests and runtime dependencies are validated without executing JavaScript', async (t) => {
  const box = sandbox(t)
  const bytes = readFileSync(join(box.source('plugins'), 'plugins', build.file))
  const files = await unpack(bytes)
  async function repack(path: string, text: string) {
    const dir = mkdtempSync(join(box.root, 'archive-'))
    for (const [key, value] of files) put(join(dir, 'package', key), key === path ? text : value)
    const file = join(dir, 'clock.tgz')
    await create(
      { cwd: dir, file, gzip: true },
      [...files.keys()].map((k) => 'package/' + k),
    )
    return readFileSync(file)
  }
  const entry = files.get('dist/index.js')!.toString()
  const inert = await repack('dist/index.js', 'throw new Error("A submitted module ran")\n' + entry)
  assert.equal((await inspectPackage(inert, build)).data.pluginId, build.pluginId)
  const invalid = await repack(
    'dist/index.js',
    entry.replace("id: 'demo-clock'", "id: 'other-clock'"),
  )
  await assert.rejects(inspectPackage(invalid, build), /manifest_mismatch/)
  const dynamic = await repack(
    'dist/index.js',
    entry
      .replace('manifest: {', 'manifest: Object.freeze({')
      .replace('  },\n  async create', '  }),\n  async create'),
  )
  await assert.rejects(inspectPackage(dynamic, build), /invalid_package/)
  await assert.rejects(
    inspectPackage(await repack('ui/index.js', 'export function mount() {}'), build),
    /ui_integrity/,
  )
  const pkg = JSON.parse(files.get('package.json')!.toString())
  pkg.dependencies = { example: '1.0.0' }
  await assert.rejects(
    inspectPackage(await repack('package.json', JSON.stringify(pkg)), build),
    /external_runtime/,
  )
  delete pkg.dependencies
  pkg.hhPlugin.permissions = ['storage:read']
  await assert.rejects(
    inspectPackage(await repack('package.json', JSON.stringify(pkg)), build),
    /permission_mismatch/,
  )
  await assert.rejects(inspectPackage(bytes, { ...build, version: '2.0.0' }), /version_mismatch/)
})

test('reject tag movement and lock substitutions before approval', async (t) => {
  const box = sandbox(t)
  const repo = box.source('plugins')
  const engine = box.engine({ sources: plugins })
  git(repo, 'tag', '-f', build.tag, 'HEAD')
  const moved = await sync(engine, 'check')
  assert.equal(moved.issues[0]?.code, 'tag_mismatch')
  git(repo, 'tag', '-f', build.tag, build.codeCommit)
  const path = join(repo, 'plugins/items/demo-clock/release.lock.json')
  const original = read(path)
  put(path, { ...original, integrity: integrity(Buffer.from('changed')) })
  commit(repo)
  assert.equal((await sync(engine, 'check')).issues[0]?.code, 'integrity_mismatch')
})

test('reject redirects, unexpected tarball roots and a corrupt registry response', async (t) => {
  let behavior = 'redirect'
  let origin = ''
  const server = createServer((req, res) => {
    if (behavior === 'redirect') return res.writeHead(302, { Location: '/elsewhere' }).end()
    if (req.url === tarPath(build)) return res.end('corrupt')
    const dist = {
      integrity: build.integrity,
      tarball: origin + tarPath(build) + (behavior === 'other' ? '?different' : ''),
    }
    res.end(
      JSON.stringify({
        name: build.name,
        versions: { [build.version]: { name: build.name, version: build.version, dist } },
        'dist-tags': { latest: build.version },
      }),
    )
  })
  server.listen(0, loopback())
  await once(server, 'listening')
  t.after(() => closeServer(server))
  const address = server.address()
  assert(address && typeof address === 'object')
  origin = 'http://' + loopback() + ':' + address.port
  await assert.rejects(downloadRelease(origin, build), /registry_redirect/)
  behavior = 'other'
  await assert.rejects(downloadRelease(origin, build), /invalid_tarball/)
  behavior = 'corrupt'
  await assert.rejects(downloadRelease(origin, build), /integrity_mismatch/)
  await assert.rejects(downloadRelease('https://example.org', build), /invalid_registry/)
})

test('pet and theme media, filenames and manifest versions are checked before publication', async (t) => {
  const box = sandbox(t)
  const pets = box.source('pets'),
    themes = box.source('themes')
  const e = box.engine({
    sources: sample.sources.filter((s) => s.kind === 'pet' || s.kind === 'theme'),
  })
  put(join(pets, 'pets/items/demo-pet/package/assets/gaze.png'), 'bad image')
  put(join(themes, 'themes/items/demo-theme/package/assets/extra.png'), 'unreferenced')
  const json = join(themes, 'themes/items/sea-glass/package/theme.json')
  put(json, { ...read(json), version: '1.0.1' })
  commit(pets)
  commit(themes)
  const result = await sync(e, 'check')
  assert.equal(result.counts.rejected, 3)
  assert.deepEqual(result.issues.map((i) => i.code).sort(), [
    'invalid_atlas',
    'unexpected_asset',
    'version_mismatch',
  ])
})
