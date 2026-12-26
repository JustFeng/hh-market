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
import { project, parseJson, schema, filePattern } from './verify/inputs.ts'

const config = (name: string) =>
  parseJson<any>(readFileSync(join(project, 'config', name + '.json')), name + '.json')
export const policy = config('policy') as {
  registryId: string
  governanceRef: string
  tags: string[]
  codeRepos: Record<string, string>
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
  for (const entry of input.sources ?? config('sources')) {
    const source = schema<Source>(
      'source-entry#SourceConfig',
      { ...entry, ref: input.sourceRefs?.[entry.sourceId] ?? entry.ref },
      'sources.json',
    )
    requireValue(!Object.hasOwn(paths, source.sourceId), 'duplicate_source', 'sources.json')
    requireValue(
      !source.repo.endsWith('/..') && !source.repo.includes('/.'),
      'invalid_source',
      'sources.json',
    )
    paths[source.sourceId] = resolve(
      input.sourcePaths?.[source.sourceId] ?? join(root, source.repo.split('/')[1]!),
    )
    sources.push(source)
  }
  requireValue(sources.length > 0, 'invalid_source', 'sources.json')
  const approvedBuilds: ApprovedBuild[] = input.approvedBuilds ?? config('releases')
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
export function environmentOptions(): Options {
  const path = process.env.HH_MARKET_CONFIG
  if (!path) return {}
  const { sourceRoot, sourcePaths, sourceRefs, governanceRepo, governanceRef, registryUrl } =
    parseJson<Options>(readFileSync(path), 'config.json')
  return {
    ...(sourceRoot && { sourceRoot }),
    ...(sourcePaths && { sourcePaths }),
    ...(sourceRefs && { sourceRefs }),
    ...(governanceRepo && { governanceRepo }),
    ...(governanceRef && { governanceRef }),
    ...(registryUrl && { registryUrl }),
  }
}
