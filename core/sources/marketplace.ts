import { z } from 'zod'
import { requireValue, type Source } from '../model.ts'
import { digestPattern, filePattern, parseJson, slugPattern } from '../verify/inputs.ts'
import type { SourceIndex } from './source-index.ts'

const text = z.string().regex(/\S/)
const copy = z.strictObject({ title: text, summary: text })
const file = z.strictObject({
  path: z.string().max(256).regex(filePattern),
  size: z.number().int().positive().max(20 * 1024 * 1024),
  sha256: z.string().regex(digestPattern),
})
const release = z.strictObject({
  id: z.string().regex(slugPattern),
  version: z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
  author: text,
  license: text,
  source: z.url({ protocol: /^https$/ }).optional(),
  tags: z.array(text).max(8),
  copy: z.strictObject({ en: copy, 'zh-CN': copy }),
  files: z.array(file).min(2).max(512),
})
export type MarketplaceRelease = z.infer<typeof release>
const category = z.array(release).max(10000)
const catalog = z.strictObject({
  schemaVersion: z.literal(1),
  categories: z.strictObject({ ideas: category, plugins: category, pets: category, themes: category }),
})

export function marketplaceIndex(bytes: Buffer, source: Source): SourceIndex {
  const path = source.indexPath ?? 'index.json'
  const result = catalog.safeParse(parseJson(bytes, path))
  requireValue(result.success, 'invalid_marketplace_index', path)
  const selected = result.data.categories[`${source.kind}s`]
  return {
    schemaVersion: 1,
    items: selected.map((item) => {
      const prefix = source.root + '/' + item.id + '/'
      const required = new Set(['listing.json', source.kind + '.json'])
      if (source.kind === 'idea') {
        required.add('prompts/en.md')
        required.add('prompts/zh-CN.md')
      }
      for (const file of item.files) {
        const name = file.path.slice(prefix.length)
        const media = (source.kind === 'theme' || source.kind === 'pet') &&
          /^assets\/[\w-]+\.(?:png|gif|svg)$/.test(name)
        requireValue(file.path.startsWith(prefix) && (required.delete(name) || media), 'invalid_index_path', path)
      }
      requireValue(required.size === 0, 'missing_file', path)
      return { slug: item.id, files: item.files, marketplace: item }
    }),
  }
}
