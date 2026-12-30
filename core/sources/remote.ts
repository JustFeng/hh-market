import { type ApprovedBuild, MarketError, requireValue, type Source, type SourceReport } from '../model.ts'
import { commitPattern, hashJson, sha256 } from '../verify/inputs.ts'
import { type IndexedFile, maxIndexBytes, mirrorBase, parseIndex, type SourceIndex } from './source-index.ts'
import type { SourceTree } from './tree.ts'
import type { GitTree } from './git.ts'
import type { MarketplaceRelease } from './marketplace.ts'

// A torn or unavailable remote read must abort publication, even inside an item adapter.
export class RemoteReadError extends MarketError {}

async function download(url: string, path: string, limit: number) {
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(20000),
    })
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel()
      throw new RemoteReadError(
        response.status >= 300 && response.status < 400 ? 'source_redirect' : 'source_unavailable',
        path,
      )
    }
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body.cancel()
      throw new RemoteReadError('file_size', path)
    }
    let size = 0
    const chunks: Uint8Array[] = []
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > limit) throw new RemoteReadError('file_size', path)
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  } catch (error) {
    if (error instanceof RemoteReadError) throw error
    throw new RemoteReadError('source_unavailable', path)
  }
}

export class RemoteIndexTree implements SourceTree {
  readonly commit: string
  readonly marketplace = new Map<string, MarketplaceRelease>()
  private readonly git: GitTree | undefined
  private readonly base: string
  private readonly files = new Map<string, IndexedFile>()
  private readonly reads = new Map<string, Promise<Buffer>>()
  private readonly dates = new Map<string, string>()
  private readonly digests = new Map<string, string>()
  private readonly packagePaths = new Map<string, string[]>()
  private readonly refs: Map<string, string> | undefined

  private constructor(
    source: Source,
    commit: string,
    base: string,
    index: SourceIndex,
    builds: ApprovedBuild[],
    refs?: Map<string, string>,
    git?: GitTree,
  ) {
    this.git = git
    this.commit = commit
    this.base = base
    this.refs = refs
    const approvals = hashJson(builds.map((build) => [
      build, refs?.get('refs/tags/' + build.tag) ?? null,
    ]))
    for (const item of index.items) {
      for (const file of item.files) this.files.set(file.path, file)
      const dir = source.root + '/' + item.slug
      if (item.marketplace) this.marketplace.set(item.slug, item.marketplace)
      if (item.updatedAt) this.dates.set(dir, item.updatedAt)
      this.digests.set(item.slug, hashJson([item, approvals]))
      if (source.kind === 'plugin') {
        const paths = item.files.map((file) => file.path).filter((path) => !path.startsWith(dir + '/'))
        this.packagePaths.set(item.slug, paths)
      }
    }
  }

  static async fromGit(source: Source, git: GitTree) {
    const file = source.indexPath ?? 'index.json'
    const index = parseIndex(await git.read(file, maxIndexBytes), source)
    const tree = new RemoteIndexTree(source, git.commit, '', index, [], undefined, git)
    const paths = git.paths(source.root).filter((p) => p !== 'README.md')
    requireValue(paths.length === tree.files.size && paths.every((p) => {
      const path = source.root + '/' + p
      return tree.files.get(path)?.size === git.size(path)
    }), 'stale_index', file)
    return tree
  }

  static async open(
    source: Source,
    builds: ApprovedBuild[],
    report: SourceReport,
    refs?: Map<string, string>,
    indexes = new Map<string, Promise<Buffer>>(),
  ) {
    const pin = commitPattern.test(source.ref) ? source.ref : undefined
    let base: string
    if (source.rawBaseUrl) {
      base = mirrorBase(source)
    } else {
      requireValue(refs, 'invalid_ref', 'source.json')
      const head = pin ?? refs.get(source.ref)
      requireValue(head, 'invalid_ref', 'source.json')
      report.commit = head
      base = 'https://raw.githubusercontent.com/' + source.repo + '/' + head + '/'
    }
    if (source.directory) base += source.directory + '/'
    const path = source.indexPath ?? 'index.json'
    report.indexUrl = base + path
    if (!indexes.has(report.indexUrl)) indexes.set(report.indexUrl, download(report.indexUrl, path, maxIndexBytes))
    const bytes = await indexes.get(report.indexUrl)!
    report.indexSha256 = sha256(bytes)
    const index = parseIndex(bytes, source)
    const resolved = report.commit ?? pin
    requireValue(!resolved || !index.commit || index.commit === resolved, 'index_commit_mismatch', path)
    // Mirrors without Git metadata use a content identity in the v1 40-hex field.
    if (!resolved && !index.commit) report.commitSource = 'index-digest'
    report.commit = resolved ?? index.commit ?? report.indexSha256.slice(0, 40)
    return new RemoteIndexTree(source, report.commit, base, index, builds, refs)
  }

  paths(prefix: string) {
    return [...this.files.keys()]
      .filter((path) => path.startsWith(prefix + '/'))
      .map((path) => path.slice(prefix.length + 1))
  }

  size(path: string) {
    const file = this.files.get(path)
    if (!file) throw new RemoteReadError('unindexed_file', path)
    return file.size
  }

  async read(path: string, max = 65536) {
    const size = this.size(path)
    if (size > max) throw new RemoteReadError('file_size', path)
    let read = this.reads.get(path)
    if (!read) {
      const input = this.git ? this.git.read(path, size) : download(this.base + path, path, size)
      read = input.then((bytes) => {
        if (bytes.length !== size || sha256(bytes) !== this.files.get(path)!.sha256)
          throw new RemoteReadError('source_digest_mismatch', path)
        return bytes
      })
      this.reads.set(path, read)
    }
    return read
  }

  itemDigest(slug: string) {
    return this.digests.get(slug)!
  }

  verifyPackagePaths(slug: string, archive: string | undefined, files: string[]) {
    const expected = new Set(files.map((path) => 'packages/' + slug + '/' + path))
    if (archive) expected.add(archive)
    const declared = this.packagePaths.get(slug)!
    if (declared.length !== expected.size || !declared.every((path) => expected.has(path)))
      throw new RemoteReadError('invalid_package_index', 'release.lock.json')
  }

  async changedAt(dir: string) {
    if (this.git) return this.git.changedAt(dir)
    // Content-only indexes have no clock. Record first observation for a changed release.
    return this.dates.get(dir) ?? new Date().toISOString()
  }

  async codeAt(_slug: string, tag: string, codeCommit: string) {
    if (this.refs) requireValue(this.refs.get('refs/tags/' + tag) === codeCommit, 'tag_mismatch')
    return this
  }
}
