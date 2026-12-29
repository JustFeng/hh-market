import { watch } from 'node:fs'
import type { RequestListener } from 'node:http'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { configuredClient, launchClient } from './client.ts'
import { createSyncEngine, MarketError, type Request, type ListOptions } from '../../core/index.ts'
import { requireValue } from '../../core/model.ts'
import { saveJson } from '../../core/files.ts'
import { demoReleases, loopback, startRegistry } from '../../core/sources/registry.ts'
import { listen, readOnly, serveFiles } from '../serve/https.ts'
import { optionalModule, render, type Layout } from '../serve/sites.ts'
import { prepare, tlsFiles } from './prepare.ts'

export async function startService(initial: Layout) {
  const engine = createSyncEngine()
  const settings = engine.config
  const prepared = await prepare(engine)
  const files = tlsFiles(settings.home)
  const tls = { cert: await readFile(files.cert), key: await readFile(files.key) }
  const cleanups: Array<() => Promise<void> | void> = []
  let stopped = false
  let generation: Awaited<ReturnType<typeof render>> | undefined
  let last: Awaited<ReturnType<typeof render>> | undefined
  let chain = Promise.resolve()
  let timer: NodeJS.Timeout | undefined
  async function close() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    const errors = []
    for (const cleanup of cleanups.reverse())
      try {
        await cleanup()
      } catch (error) {
        errors.push(error)
      }
    await chain
    if (generation) await rm(generation.directory, { force: true, recursive: true })
    if (last) await rm(last.directory, { force: true, recursive: true })
    requireValue(!errors.length, 'shutdown_failed')
  }
  try {
    const npm = await startRegistry(await demoReleases(settings))
    cleanups.push(npm.close)
    const core = createSyncEngine({
      home: settings.home,
      sourcePaths: settings.paths,
      sources: settings.sources,
      governanceRepo: settings.governanceRepo,
      governanceRef: settings.governanceRef,
      approvedBuilds: settings.approvedBuilds,
      registryUrl: npm.url,
    })
    cleanups.push(() => core.idle())
    const { runId } = await core.enqueueSync({ idempotencyKey: randomUUID(), mode: 'publish' })
    const run = await core.waitForRun(runId)
    requireValue(run.revision, 'publication_failed')
    const content = await listen(tls, loopback(), async (req, res, path) => {
      if (!readOnly(req, res)) return
      if (!path.startsWith('/registry/v1/')) {
        res.writeHead(404).end()
        return
      }
      await serveFiles(res, join(settings.home, 'public'), path)
    })
    cleanups.push(content.close)
    const origins: string[] = []
    let admin: { handle: RequestListener; report: RequestListener; close: () => void } | undefined
    cleanups.push(() => admin?.close())
    for (const i of [0, 1, 2, 3]) {
      const site = await listen(tls, loopback(), async (req, res, path) => {
        const instance = generation?.sites[i]
        if (!instance) {
          res.writeHead(404).end()
          return
        }
        if (path === '/api/v1/stats/events' && admin) return admin.report(req, res)
        if (!readOnly(req, res)) return
        if (path === '/api/v1/catalog' && instance.catalog) return instance.catalog(req, res)
        if (path === '/') {
          res.writeHead(302, { Location: instance.url }).end()
          return
        }
        await serveFiles(res, instance.out, path)
      })
      origins.push(site.origin)
      cleanups.push(site.close)
    }
    const api = await optionalModule(process.env.HH_MARKET_ADMIN_MODULE, 'admin/api/index.ts')
    let adminUrl: string | null = null
    if (api) {
      const server = await listen(
        tls,
        prepared.adminAddress,
        (req, res) => admin!.handle(req, res),
        prepared.adminHost,
      )
      cleanups.push(server.close)
      async function translate<T>(op: () => Promise<T>) {
        try {
          return await op()
        } catch (error) {
          if (error instanceof MarketError && error.code === 'conflict') throw new api.ApiError(409)
          if (error instanceof MarketError && error.code.startsWith('invalid_'))
            throw new api.ApiError(400)
          throw error
        }
      }
      admin = api.createAdmin({
        origin: server.origin,
        core: {
          enqueueSync: (input: Request) => translate(() => core.enqueueSync(input)),
          listRuns: (filter: ListOptions) => translate(() => core.listRuns(filter)),
          getRun: core.getRun,
        },
        catalog: core.catalog,
        governanceRepo: settings.governanceRepo,
        sourceIds: settings.sources.map((source) => source.sourceId),
        reportingOrigins: origins,
      })
      adminUrl = server.origin + '/admin/login/'
    }
    const registryUrl = content.origin + '/registry/v1/'
    const connection = {
      registryUrl,
      registryId: prepared.registryId,
      keyId: prepared.keyId,
      publicKey: prepared.publicKey,
      npmRegistry: npm.url,
      certificate: prepared.certificate,
    }
    const clientConfig = join(settings.home, 'client', 'registry.json')
    const published = await core.history()
    await saveJson(clientConfig, {
      registryRoot: registryUrl,
      registryId: prepared.registryId,
      keyId: prepared.keyId,
      publicKeyFile: prepared.publicKey,
      certificate: prepared.certificate,
      npmRegistry: npm.url + '/',
      minimumSequence: published[0]?.sequence ?? 1,
    })
    let client: Awaited<ReturnType<typeof launchClient>> | undefined
    function describe() {
      const { sites, sequence, revision, mode, layout, portal } = generation!
      return {
        ...connection,
        adminUrl,
        portal,
        sites: sites.map(({ out: _, catalog: _catalog, ...site }) => site),
        mode,
        layout,
        sequence,
        revision,
        platform: prepared.platform,
        clientConfig,
        client: client?.status() ?? null,
      }
    }
    async function configure(options: Layout) {
      const task = chain.then(async () => {
        requireValue(!stopped, 'stopping')
        const next = await render(settings, origins, options)
        const stale = last
        last = generation
        generation = next
        if (stale) await rm(stale.directory, { recursive: true, force: true })
        return describe()
      })
      chain = task.then(
        () => {},
        () => {},
      )
      return task
    }
    const changes = watch(settings.registry, (_event, file) => {
      if (file !== 'current.json' || stopped) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (generation && !stopped)
          void configure({ mode: generation.mode, layout: generation.layout }).catch(() =>
            console.error('Portal refresh failed. Previous generation retained.'),
          )
      }, 100)
    })
    cleanups.push(() => changes.close())
    await configure(initial)
    const launcher = await configuredClient()
    if (launcher) {
      client = await launchClient(launcher, clientConfig, prepared.certificate)
      cleanups.push(client.stop)
    }
    return { configure, describe, close }
  } catch (error) {
    await close()
    throw error
  }
}
