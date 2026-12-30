import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, join, isAbsolute, relative } from 'node:path'
import {
  type Options,
  type Settings,
  type Source,
  type ApprovedBuild,
  requireValue,
} from './model.ts'
import { project, parseJson, schema, filePattern, commitPattern } from './verify/inputs.ts'
import { mirrorBase } from './sources/source-index.ts'

const config = (name: string) =>
  parseJson<any>(readFileSync(join(project, 'config', name + '.json')), name + '.json')
export const policy = config('policy') as {
  registryId: string
  governanceRef: string
  tags: string[]
  codeRepos: Record<string, string>
  marketplaceIdeas: Record<string, string>
  marketplacePlugins: { manifestSha256: string; integrity: string; capabilities: string[] }[]
  maxConcurrentSources: number
  validitySeconds: number
  retainSnapshots: number
  distTags: string[]
}
export function marketHome() {
  return resolve(process.env.HH_MARKET_HOME || join(homedir(), '.hh-market', 'demo'))
}

export function settings(input: Options = {}): Settings {
  const home = resolve(input.home ?? marketHome())
  requireValue(!isInside(project, home), 'unsafe_home')
  const root = resolve(input.sourceRoot ?? process.env.HH_MARKET_SOURCES ?? resolve(project, '..'))
  const paths: Record<string, string> = Object.create(null)
  const sources: Source[] = []
  const offline = input.offline || process.env.HH_MARKET_OFFLINE === '1'
  const entries = input.sources ?? config('sources')
  requireValue(Array.isArray(entries), 'invalid_source', 'sources.json')
  const ids = new Set<string>()
  for (const entry of entries) {
    const override = input.sourceRefs && Object.hasOwn(input.sourceRefs, entry?.sourceId)
      ? input.sourceRefs[entry.sourceId]
      : undefined
    const source = schema<Source>(
      'source-entry#SourceConfig',
      { ...entry, ref: override ?? entry?.ref },
      'sources.json',
    )
    requireValue(!ids.has(source.sourceId), 'duplicate_source', 'sources.json')
    ids.add(source.sourceId)
    requireValue(
      !source.repo.endsWith('/..') && !source.repo.includes('/.'),
      'invalid_source',
      'sources.json',
    )
    if (!source.ref.startsWith('refs/') && !commitPattern.test(source.ref))
      source.ref = 'refs/heads/' + source.ref
    if (source.format === 'marketplace')
      requireValue(!source.directory && source.root === source.kind + 's', 'invalid_source', 'sources.json')
    if (source.rawBaseUrl) mirrorBase(source)
    const path = input.sourcePaths && Object.hasOwn(input.sourcePaths, source.sourceId)
      ? input.sourcePaths[source.sourceId]
      : undefined
    if (offline || path !== undefined) {
      requireValue(path === undefined || (typeof path === 'string' && path.length), 'invalid_path')
      paths[source.sourceId] = resolve(path ?? join(root, source.repo.split('/')[1]!))
    }
    sources.push(source)
  }
  requireValue(sources.length > 0, 'invalid_source', 'sources.json')
  // A package from the old demo registry cannot authorize a marketplace listing.
  const approvedBuilds: ApprovedBuild[] = input.approvedBuilds ??
    (sources.some((s) => s.kind === 'plugin' && !s.format) ? config('releases') : [])
  const seen = new Set<string>()
  for (const { sourceId, file, ...approved } of approvedBuilds) {
    schema('source-entry#ReleaseLock', approved, 'releases.json')
    requireValue(
      filePattern.test(file) &&
        file.startsWith('releases/') &&
        file.endsWith('.tgz') &&
        approved.codeCommit &&
        approved.tag === 'v' + approved.version,
      'invalid_build',
      'releases.json',
    )
    const key = approved.name + '@' + approved.version
    requireValue(!seen.has(key), 'duplicate_build', 'releases.json')
    seen.add(key)
  }
  const registryUrl = input.registryUrl ?? process.env.HH_MARKET_NPM_REGISTRY
  return {
    home,
    sources,
    paths,
    privateDir: join(home, 'private'),
    registry: join(home, 'public', 'registry', 'v1'),
    governanceRepo: resolve(
      input.governanceRepo ?? process.env.HH_MARKET_GOVERNANCE_REPO ?? project,
    ),
    governanceRef:
      input.governanceRef ?? process.env.HH_MARKET_GOVERNANCE_REF ?? policy.governanceRef,
    approvedBuilds,
    ...(registryUrl ? { registryUrl } : {}),
  }
}
export function isInside(base: string, target: string) {
  const rel = relative(base, target)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\')
}
export function environmentOptions(path = process.env.HH_MARKET_CONFIG): Options {
  if (path === undefined) return {}
  requireValue(path.length, 'invalid_config')
  const input = parseJson<Options | Source[]>(readFileSync(path), 'config.json')
  if (Array.isArray(input)) return { sources: input }
  requireValue(input && typeof input === 'object', 'invalid_config')
  const {
    sources, offline, sourceRoot, sourcePaths, sourceRefs, governanceRepo, governanceRef, registryUrl,
  } = input
  requireValue(sources === undefined || Array.isArray(sources), 'invalid_config')
  for (const map of [sourcePaths, sourceRefs]) {
    if (map === undefined) continue
    requireValue(
      map && typeof map === 'object' && !Array.isArray(map) &&
        Object.values(map).every((value) => typeof value === 'string' && value.length),
      'invalid_config',
    )
  }
  requireValue(offline === undefined || typeof offline === 'boolean', 'invalid_config')
  return {
    ...(sources !== undefined && { sources }),
    ...(offline && { offline }),
    ...(sourceRoot && { sourceRoot }),
    ...(sourcePaths && { sourcePaths }),
    ...(sourceRefs && { sourceRefs }),
    ...(governanceRepo && { governanceRepo }),
    ...(governanceRef && { governanceRef }),
    ...(registryUrl && { registryUrl }),
  }
}
