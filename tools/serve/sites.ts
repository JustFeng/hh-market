import type { RequestListener } from 'node:http'
import { existsSync } from 'node:fs'
import { readFile, cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { kinds, type Kind, type Settings, type Manifest, requireValue } from '../../core/model.ts'
import { project, parseJson } from '../../core/verify/inputs.ts'
import { activeState } from '../../core/index/publish.ts'
import { resources } from '../../core/index/snapshot.ts'
import { publicKeyPath, readTrust } from '../../core/index/trust.ts'
import { saveJson } from '../../core/files.ts'

export type Layout = { mode: 'hub' | 'multi-home'; layout: 'unified' | 'split' }
export function layout(mode: string, layout: string): Layout {
  requireValue(
    (mode === 'hub' || mode === 'multi-home') && (layout === 'unified' || layout === 'split'),
    'invalid_layout',
  )
  return { mode, layout }
}

export async function optionalModule(explicit: string | undefined, relative: string) {
  const path = resolve(explicit || join(project, relative))
  if (!explicit && !existsSync(path)) return undefined
  requireValue(existsSync(path), 'missing_integration')
  return import(pathToFileURL(path).href)
}

type Routes = {
  enabledMarkets: Kind[]
  routes: Record<Kind, { base: string }>
  basePath: string
  allowedOrigins: string[]
}
export function routePlan(config: Routes, origins: string[], layout: Layout['layout']) {
  const sites = layout === 'unified' ? [kinds] : kinds.map((k) => [k])
  return sites.map((enabled, i) => {
    const copy = structuredClone(config)
    copy.enabledMarkets = [...enabled]
    copy.allowedOrigins = []
    if (layout === 'split') {
      for (const [position, kind] of kinds.entries()) {
        if (i === position) continue
        const origin = origins[position]!
        copy.allowedOrigins.push(origin)
        copy.routes[kind].base = origin + config.basePath + config.routes[kind].base.slice(1)
      }
    }
    return copy
  })
}

// On the core-only branch there is no renderer. Mirror only each site's data and expose a JSON descriptor.
async function mirror(
  s: Settings,
  root: string,
  config: Routes,
  mode: string,
  state: Awaited<ReturnType<typeof activeState>>,
) {
  const { revision } = state.pointer!
  const base = 'snapshots/' + revision + '/'
  const files = new Set([
    'current.json',
    base + 'manifest.json',
    base + 'unlisted.json',
    base + 'withdrawn.json',
  ])
  const manifest = parseJson<Manifest>(
    await readFile(join(s.registry, base, 'manifest.json')),
    'manifest.json',
  )
  for (const link of manifest.indexes)
    if (config.enabledMarkets.includes(link.kind)) files.add(base + link.path)
  for (const { item } of state.snapshot.records.values()) {
    if (!config.enabledMarkets.includes(item.kind)) continue
    files.add(base + 'items/' + item.id + '.json')
    for (const ref of resources(item)) files.add(ref.path)
  }
  for (const file of files) {
    const out = join(root, 'registry', 'v1', file)
    await mkdir(dirname(out), { recursive: true })
    await cp(join(s.registry, file), out)
  }
  await saveJson(join(root, 'market', 'index.json'), { mode, revision, ...config })
}

export async function render(s: Settings, origins: string[], options: Layout) {
  const portal = await optionalModule(process.env.HH_MARKET_PORTAL_MODULE, 'web/build.mjs')
  const settings = parseJson<Routes>(
    await readFile(join(project, 'config', 'routes.json')),
    'routes.json',
  )
  const routes = routePlan(settings, origins, options.layout)
  const state = await activeState(s)
  requireValue(state.pointer && !state.expired, 'missing_active_snapshot')
  const { keyId, registryId } = await readTrust(s)
  const trust = {
    keyId,
    registryId,
    root: s.registry,
    key: await readFile(publicKeyPath(s)),
    minimum: state.pointer.sequence,
  }
  const directory = await mkdtemp(join(s.privateDir, 'sites-'))
  try {
    const sites = []
    for (const [i, config] of routes.entries()) {
      const out = join(directory, String(i))
      let catalog: RequestListener | undefined
      if (portal) {
        const result = await portal.build({
          env: { PORTAL_MODE: options.mode },
          config,
          trust,
          out,
        })
        catalog = result.catalog
        requireValue(result.site.sequence === state.pointer.sequence, 'pointer_changed')
      } else await mirror(s, out, config, options.mode, state)
      sites.push({
        origin: origins[i]!,
        out,
        catalog,
        markets: config.enabledMarkets,
        url: origins[i] + config.basePath + 'market/' + (portal ? '' : 'index.json'),
      })
    }
    return {
      directory,
      sites,
      sequence: state.pointer.sequence,
      revision: state.pointer.revision,
      portal: !!portal,
      ...options,
    }
  } catch (error) {
    await rm(directory, { force: true, recursive: true })
    throw error
  }
}
