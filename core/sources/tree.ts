import { type Settings, type Source, type SourceReport, requireValue } from '../model.ts'
import { branchHead, GitTree } from './git.ts'
import { RemoteIndexTree } from './remote.ts'

export interface SourceTree {
  readonly commit: string
  paths(prefix: string): string[]
  size(path: string): number
  read(path: string, max?: number): Promise<Buffer>
  changedAt(dir: string): Promise<string>
  codeAt(slug: string, tag: string, codeCommit: string): Promise<SourceTree>
  verifyPackagePaths?(slug: string, archive: string | undefined, files: string[]): void
  itemDigest?(slug: string): string
}

export function sourceReport(settings: Settings, source: Source): SourceReport {
  const { sourceId, repo, ref } = source
  return { sourceId, repo, ref, transport: settings.paths[sourceId] ? 'local-git' : 'remote-index' }
}

export async function openSource(
  settings: Settings,
  source: Source,
  report = sourceReport(settings, source),
  lastCommit?: string,
): Promise<SourceTree> {
  const repo = settings.paths[source.sourceId]
  let tree: SourceTree
  if (repo) {
    report.commit = await branchHead(repo, source.ref)
    const roots = source.kind === 'plugin' ? [source.root, 'releases'] : [source.root]
    const git = await GitTree.open(repo, report.commit, roots)
    requireValue(!git.files.has(source.root), 'invalid_tree', 'source.json')
    if (lastCommit)
      requireValue(await git.descendsFrom(lastCommit), 'source_rewind', 'source.json')
    tree = git
  } else {
    const builds = settings.approvedBuilds.filter((b) => b.sourceId === source.sourceId)
    tree = await RemoteIndexTree.open(source, builds, report)
  }
  if (lastCommit && source.ref.startsWith('refs/tags/'))
    requireValue(tree.commit === lastCommit, 'tag_moved', 'source.json')
  return tree
}
