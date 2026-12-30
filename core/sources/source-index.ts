import { type Source, requireValue } from '../model.ts'
import { filePattern, parseJson, schema } from '../verify/inputs.ts'
import { marketplaceIndex, type MarketplaceRelease } from './marketplace.ts'

export const maxIndexBytes = 2 * 1024 * 1024
export const maxSourceBytes = 64 * 1024 * 1024
export type IndexedFile = { path: string; size: number; sha256: string }
export type SourceIndex = {
  schemaVersion: 1
  commit?: string
  items: { slug: string; updatedAt?: string; files: IndexedFile[]; marketplace?: MarketplaceRelease }[]
}

// Validate the literal path before URL parsing can silently collapse traversal segments.
export function mirrorBase(source: Source) {
  const input = source.rawBaseUrl!
  const ref = source.ref.replace(/^refs\/(heads|tags)\//, '')
  const base = input.replace('{ref}', ref)
  const match = /^(https?):\/\/([a-zA-Z0-9.-]+|\[::1\])(:\d+)?(?:\/(.*))?$/.exec(input)
  const path = match?.[4]?.replace('{ref}', ref).replace(/\/$/, '')
  requireValue(
    match &&
      (match[1] === 'https' || match[2] === '127.0.0.1' || match[2] === '[::1]') &&
      (!path || filePattern.test(path)) &&
      URL.canParse(base),
    'invalid_source_url',
    'sources.json',
  )
  const url = new URL(base)
  return url.href.endsWith('/') ? url.href : url.href + '/'
}

function allowed(source: Source, slug: string, path: string) {
  const dir = source.root + '/' + slug + '/'
  if (path.startsWith(dir)) {
    const name = path.slice(dir.length)
    if (name === 'market.json' || /\.(png|webp|jpe?g|gif)$/.test(name)) return true
    if (source.kind === 'idea') return /\.(md|txt)$/.test(name)
    if (source.kind === 'plugin') return name === 'release.lock.json'
    return name === 'package/' + source.kind + '.json'
  }
  if (source.kind !== 'plugin') return false
  if (/^releases\/[^/]+\.tgz$/.test(path)) return true
  const prefix = 'packages/' + slug + '/'
  return path.startsWith(prefix) &&
    /^(?:package\.json|LICENSE|README\.md|.+\.(?:[cm]?js|css|json|png|webp|jpe?g|gif))$/.test(path.slice(prefix.length))
}

export function parseIndex(bytes: Buffer, source: Source) {
  const file = source.indexPath ?? 'index.json'
  requireValue(bytes.length <= maxIndexBytes, 'index_too_large', file)
  const merged = source.format === 'marketplace'
  const index = merged
    ? marketplaceIndex(bytes, source)
    : schema<SourceIndex>('source-entry#SourceIndex', parseJson(bytes, file), file)
  const slugs = new Set<string>()
  const paths = new Set<string>()
  let total = 0
  for (const { slug, files } of index.items) {
    requireValue(!slugs.has(slug), 'duplicate_slug', file)
    slugs.add(slug)
    const dir = source.root + '/' + slug + '/'
    for (const { path, size } of files) {
      requireValue(path !== file && (merged || allowed(source, slug, path)), 'invalid_index_path', file)
      requireValue(!paths.has(path), 'duplicate_path', file)
      paths.add(path)
      total += size
      requireValue(total <= maxSourceBytes && paths.size <= 4096, 'source_too_large', file)
    }
    if (merged) continue
    requireValue(paths.has(dir + 'market.json'), 'missing_file', file)
    if (source.kind === 'plugin') requireValue(paths.has(dir + 'release.lock.json'), 'missing_file', file)
  }
  return index
}
