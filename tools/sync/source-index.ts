import { parseArgs } from 'node:util'
import { join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { settings, environmentOptions } from '../../core/config.ts'
import { atomic } from '../../core/files.ts'
import { type ReleaseLock, requireValue } from '../../core/model.ts'
import { GitTree, headCommit } from '../../core/sources/git.ts'
import { parseIndex, type SourceIndex } from '../../core/sources/source-index.ts'
import { compare, jsonBytes, parseJson, sha256, integrity } from '../../core/verify/inputs.ts'
import { inspectPackage, maxTgz } from '../../core/verify/package.ts'

const { values } = parseArgs({
  options: {
    source: { type: 'string' },
    repo: { type: 'string' },
    check: { type: 'boolean' },
  },
})
const config = settings({ ...environmentOptions(), offline: true })
const sources = config.sources.filter(source => values.source === undefined || source.sourceId === values.source)
requireValue(sources.length, 'unknown_source')
const heads = new Map<string, string>()
for (const source of sources) {
  const repo = resolve(values.repo ?? config.paths[source.sourceId]!)
  if (!heads.has(repo)) heads.set(repo, await headCommit(repo))
  const tree = await GitTree.open(repo, heads.get(repo)!, [source.root, 'releases', 'packages'], source.directory)
  const index: SourceIndex = { schemaVersion: 1, items: [] }
  const slugs = new Set(tree.paths(source.root).map((path) => path.split('/')[0]!))
  for (const slug of [...slugs].sort(compare)) {
    const dir = source.root + '/' + slug
    const paths = tree.paths(dir).map((name) => dir + '/' + name)
    if (source.kind === 'plugin') {
      const file = dir + '/release.lock.json'
      const lock = parseJson<ReleaseLock>(await tree.read(file), file)
      const build = config.approvedBuilds.find(
        (b) => b.sourceId === source.sourceId && b.name === lock.name && b.version === lock.version,
      )
      requireValue(build, 'unreviewed_release', file)
      const bytes = await tree.read(build.file, maxTgz)
      requireValue(integrity(bytes) === lock.integrity && lock.integrity === build.integrity, 'integrity_mismatch')
      paths.push(build.file)
      const { files } = await inspectPackage(bytes, lock)
      for (const [name, content] of files) {
        const path = 'packages/' + slug + '/' + name
        requireValue((await tree.read(path, maxTgz)).equals(content), 'code_mismatch', path)
        paths.push(path)
      }
    }
    const files = []
    for (const path of paths.sort(compare)) {
      const bytes = await tree.read(path, 20 * 1024 * 1024)
      files.push({ path, size: bytes.length, sha256: sha256(bytes) })
    }
    index.items.push({ slug, updatedAt: await tree.changedAt(dir), files })
  }
  const bytes = jsonBytes(index)
  parseIndex(bytes, source)
  const path = join(repo, source.directory ?? '', source.indexPath ?? 'index.json')
  if (values.check) requireValue((await readFile(path)).equals(bytes), 'stale_index')
  else await atomic(path, bytes)
  console.log(source.sourceId, index.items.length, 'items', values.check ? 'verified' : 'indexed')
}
