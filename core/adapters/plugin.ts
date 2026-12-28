import {
  type PluginData,
  type Settings,
  type Source,
  type ReleaseLock,
  requireValue,
  MarketError,
} from '../model.ts'
import type { SourceTree } from '../sources/tree.ts'
import { RemoteReadError } from '../sources/remote.ts'
import { policy } from '../config.ts'
import { hashJson, parseJson, schema } from '../verify/inputs.ts'
import { inspectPackage, maxTgz } from '../verify/package.ts'
import { startRegistry, downloadRelease, fixture } from '../sources/registry.ts'

export async function plugin(
  settings: Settings,
  source: Source,
  tree: SourceTree,
  dir: string,
  slug: string,
  version: string,
  previous?: PluginData,
) {
  const file = 'release.lock.json'
  const rawLock = parseJson<ReleaseLock>(await tree.read(dir + '/' + file), file)
  requireValue(
    typeof rawLock?.integrity === 'string' &&
      /^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/.test(rawLock.integrity),
    'integrity_mismatch',
    file,
    '/integrity',
    true,
  )
  const lock = schema<ReleaseLock>('source-entry#ReleaseLock', rawLock, file)
  requireValue(lock.version === version, 'version_mismatch', file, '/version', true)
  const approved = settings.approvedBuilds.find(
    (build) =>
      build.sourceId === source.sourceId && build.name === lock.name && build.version === version,
  )
  if (approved) {
    requireValue(
      approved.integrity === lock.integrity,
      'integrity_mismatch',
      file,
      '/integrity',
      true,
    )
    const { sourceId: _, file: __, ...pinned } = approved
    requireValue(hashJson(pinned) === hashJson(lock), 'approval_mismatch', file, '', true)
  }
  const { codeCommit, codeRepo, tag } = lock
  let code: SourceTree | undefined
  if (codeCommit && codeRepo && tag) {
    requireValue(
      policy.codeRepos[codeRepo] === source.repo && tag === 'v' + version,
      'source_mismatch',
      file,
      '/codeRepo',
      true,
    )
    try {
      code = await tree.codeAt(slug, tag, codeCommit)
    } catch {
      throw new MarketError('tag_mismatch', file, '/tag', true)
    }
  }
  if (!approved && !settings.registryUrl)
    throw new MarketError('unreviewed_release', file, '', true)
  if (settings.registryUrl && approved && tree.verifyPackagePaths) await fixture(tree, approved)
  const local = settings.registryUrl
    ? undefined
    : await startRegistry([await fixture(tree, approved!)])
  try {
    const { bytes, tagged, meta } = await downloadRelease(settings.registryUrl ?? local!.url, lock)
    const { data, files, raw } = await inspectPackage(bytes, lock)
    tree.verifyPackagePaths?.(slug, approved?.file, code ? [...files.keys()] : [])
    if (meta.hhPlugin)
      requireValue(
        hashJson(meta.hhPlugin) === hashJson(raw.hhPlugin),
        'registry_mismatch',
        file,
        '',
        true,
      )
    requireValue(
      tagged || (previous?.integrity === lock.integrity && previous.distTag === lock.distTag),
      'tag_target_changed',
      file,
      '/distTag',
    )
    if (code) {
      for (const [path, bytes] of files) {
        let original: Buffer
        try {
          original = await code.read('packages/' + slug + '/' + path, maxTgz)
        } catch (error) {
          if (error instanceof RemoteReadError) throw error
          throw new MarketError('code_mismatch', file, '/codeCommit', true)
        }
        requireValue(original.equals(bytes), 'code_mismatch', file, '/codeCommit', true)
      }
    }
    if (approved && code) {
      data.codeCommit = approved.codeCommit
      data.evidence = 'reviewed-build'
    }
    return data
  } finally {
    await local?.close()
  }
}
