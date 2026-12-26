import {
  type Settings,
  type Source,
  type Snapshot,
  type Issue,
  type Item,
  MarketError,
  requireValue,
} from '../model.ts'
import { policy } from '../config.ts'
import { compare, filePattern, slugPattern, hashJson, parseJson } from '../verify/inputs.ts'
import { normalize } from '../adapters/index.ts'
import { branchHead, GitTree } from './git.ts'

export type Scan = {
  source: Source
  commit?: string
  complete: boolean
  checked: number
  issues: Issue[]
  items: Item[]
  failed: Set<string>
  quarantine: Set<string>
  rejectedVersions: Map<string, string>
}
export function issue(error: unknown, fallback = 'sync_failed'): Issue {
  if (!(error instanceof MarketError)) return { file: 'run.json', pointer: '', code: fallback }
  return {
    file: filePattern.test(error.file) && error.file.length <= 256 ? error.file : 'source.json',
    pointer: error.pointer,
    code: error.code,
  }
}

// Bump this version when validation changes independently of the policy.
export const validationKey = (source: Source) => hashJson({ validator: 1, policy, source })

async function collectSource(
  settings: Settings,
  source: Source,
  previous: Snapshot,
  stage: string,
  lastCommit?: string,
  lastValidation?: string,
) {
  const scan: Scan = {
    source,
    complete: false,
    checked: 0,
    items: [],
    issues: [],
    failed: new Set(),
    quarantine: new Set(),
    rejectedVersions: new Map(),
  }
  try {
    const repo = settings.paths[source.sourceId]!
    const commit = await branchHead(repo, source.ref)
    scan.commit = commit
    const tree = await GitTree.open(
      repo,
      commit,
      source.adapter === 'git-npm' ? [source.root, 'releases'] : [source.root],
    )
    requireValue(!tree.files.has(source.root), 'invalid_tree', 'source.json')
    if (lastCommit) {
      if (source.ref.startsWith('refs/tags/'))
        requireValue(commit === lastCommit, 'tag_moved', 'source.json')
      requireValue(await tree.descendsFrom(lastCommit), 'source_rewind', 'source.json')
    }
    const slugs = new Set(tree.paths(source.root).map((p) => p.split('/')[0]!))
    requireValue(slugs.size <= 10000, 'source_too_large', 'source.json')
    for (const slug of [...slugs].sort(compare)) {
      scan.checked++
      if (!slugPattern.test(slug)) {
        scan.issues.push({ code: 'invalid_slug', file: source.root, pointer: '' })
        continue
      }
      const id = [source.kind, source.sourceId, slug].join('/')
      const prior = previous.records.get(id)
      // The previous signed snapshot has just been reverified, including all object bytes.
      // The registry can change independently of Git, so always recheck npm releases.
      if (
        source.kind !== 'plugin' &&
        prior?.availability === 'ready' &&
        prior.item.source.commit === commit &&
        lastValidation === validationKey(source)
      ) {
        scan.items.push(prior.item)
        continue
      }
      try {
        scan.items.push(await normalize(settings, source, tree, slug, stage, prior?.item))
      } catch (error) {
        const problem = issue(error, 'invalid_entry')
        const dir = source.root + '/' + slug + '/'
        if (!problem.file.startsWith(dir)) problem.file = dir + problem.file
        scan.failed.add(id)
        try {
          const file = dir + 'market.json'
          const candidate = parseJson<{ version?: unknown }>(await tree.read(file), file)
          if (
            typeof candidate?.version === 'string' &&
            /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(candidate.version)
          ) {
            scan.rejectedVersions.set(id, candidate.version)
          }
        } catch {
          // The primary validation issue above is authoritative. Never invent a missing version.
        }
        if (error instanceof MarketError && error.quarantine) scan.quarantine.add(id)
        scan.issues.push({ ...problem, id })
      }
    }
    const old = [...previous.records.values()].filter(
      (r) => r.item.source.sourceId === source.sourceId,
    )
    const missing = old.filter((r) => !slugs.has(r.item.slug))
    requireValue(
      missing.length <= Math.max(5, Math.floor(old.length / 2)),
      'mass_deletion',
      'source.json',
    )
    scan.complete = true
  } catch (error) {
    scan.issues.push(issue(error, 'source_unavailable'))
    scan.items = []
  }
  return scan
}

export async function collect(
  settings: Settings,
  previous: Snapshot,
  stage: string,
  commits: Record<string, string>,
  sourceId?: string,
  validation: Record<string, string> = {},
) {
  const sources = settings.sources.filter((source) => !sourceId || source.sourceId === sourceId)
  requireValue(sources.length, 'unknown_source', 'sources.json')
  const scans: Scan[] = []
  const limit = Math.min(4, policy.maxConcurrentSources)
  for (let i = 0; i < sources.length; i += limit) {
    scans.push(
      ...(await Promise.all(
        sources
          .slice(i, i + limit)
          .map((source) =>
            collectSource(
              settings,
              source,
              previous,
              stage,
              Object.hasOwn(commits, source.sourceId) ? commits[source.sourceId] : undefined,
              validation[source.sourceId],
            ),
          ),
      )),
    )
  }
  return scans
}
