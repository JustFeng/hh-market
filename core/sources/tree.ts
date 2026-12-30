import { type Settings, type Source, type SourceReport, requireValue } from '../model.ts'
import { commitPattern } from '../verify/inputs.ts'
import { branchHead, githubRefs, GitTree } from './git.ts'
import { RemoteIndexTree } from './remote.ts'
import type { MarketplaceRelease } from './marketplace.ts'

export interface SourceTree {
  readonly commit: string
  paths(prefix: string): string[]
  size(path: string): number
  read(path: string, max?: number): Promise<Buffer>
  changedAt(dir: string): Promise<string>
  codeAt(slug: string, tag: string, codeCommit: string): Promise<SourceTree>
  verifyPackagePaths?(slug: string, archive: string | undefined, files: string[]): void
  itemDigest?(slug: string): string
  marketplace?: ReadonlyMap<string, MarketplaceRelease>
}

export function sourceReport(settings: Settings, source: Source): SourceReport {
  const { sourceId, repo, ref } = source
  return { sourceId, repo, ref, transport: settings.paths[sourceId] ? 'local-git' : 'remote-index' }
}

// One resolution per repository per operation, including the approved plugin tags.
// Keep this cache local to a run so the next sync always observes branch movement.
export function sourcePins(settings: Settings, sources = settings.sources) {
  const local = new Map<string, Promise<string>>()
  const remote = new Map<string, Promise<Map<string, string>>>()
  return {
    indexes: new Map<string, Promise<Buffer>>(),
    head(repo: string, ref: string) {
      const key = JSON.stringify([repo, ref])
      if (!local.has(key)) local.set(key, branchHead(repo, ref))
      return local.get(key)!
    },
    refs(repo: string) {
      if (!remote.has(repo)) {
        const names = new Set<string>()
        for (const source of sources) {
          if (source.repo !== repo || source.rawBaseUrl || settings.paths[source.sourceId]) continue
          if (!commitPattern.test(source.ref)) names.add(source.ref)
          for (const build of settings.approvedBuilds)
            if (build.sourceId === source.sourceId) names.add('refs/tags/' + build.tag)
        }
        remote.set(repo, githubRefs(repo, [...names]))
      }
      return remote.get(repo)!
    },
  }
}

export async function openSource(
  settings: Settings,
  source: Source,
  report = sourceReport(settings, source),
  lastCommit?: string,
  pins = sourcePins(settings, [source]),
): Promise<SourceTree> {
  const repo = settings.paths[source.sourceId]
  let tree: SourceTree
  if (repo) {
    report.commit = await pins.head(repo, source.ref)
    const roots = source.format === 'marketplace'
      ? [source.root, source.indexPath ?? 'index.json']
      : source.kind === 'plugin' ? [source.root, 'releases'] : [source.root]
    const git = await GitTree.open(repo, report.commit, roots, source.directory)
    requireValue(!git.files.has(source.root), 'invalid_tree', 'source.json')
    if (lastCommit)
      requireValue(await git.descendsFrom(lastCommit), 'source_rewind', 'source.json')
    tree = source.format === 'marketplace' ? await RemoteIndexTree.fromGit(source, git) : git
  } else {
    const builds = settings.approvedBuilds.filter((b) => b.sourceId === source.sourceId)
    const refs = source.rawBaseUrl ? undefined : await pins.refs(source.repo)
    tree = await RemoteIndexTree.open(source, builds, report, refs, pins.indexes)
  }
  if (lastCommit && source.ref.startsWith('refs/tags/'))
    requireValue(tree.commit === lastCommit, 'tag_moved', 'source.json')
  return tree
}
