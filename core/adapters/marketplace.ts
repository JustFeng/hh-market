import { policy } from '../config.ts'
import { type Entry, type Item, type Source, requireValue } from '../model.ts'
import type { SourceTree } from '../sources/tree.ts'
import { hashJson, parseJson, schema, sha256 } from '../verify/inputs.ts'
import { idea } from './idea.ts'
import { pet, preview, theme } from './media.ts'

export async function normalizeMarketplace(
  source: Source,
  tree: SourceTree,
  slug: string,
  stage: string,
  origin: Item['source'],
) {
  const release = tree.marketplace?.get(slug)
  const { kind, root } = source
  const dir = root + '/' + slug
  const path = dir + '/' + kind + '.json'
  requireValue(release, 'missing_release', path)
  const { author, license, tags, version, copy } = release
  const listing = parseJson<Record<string, any>>(await tree.read(origin.path), origin.path)
  const bytes = await tree.read(path)
  const manifest = parseJson<Record<string, any>>(bytes, path)
  requireValue(
    manifest.id === slug && (kind === 'idea' ? listing.version : manifest.version) === version &&
      listing.author === author && listing.license === license && listing.source === release.source &&
      hashJson(listing.tags ?? []) === hashJson(tags),
    'identity_mismatch', origin.path,
  )
  requireValue(tags.every((tag) => policy.tags.includes(tag)), 'unknown_tag', origin.path)
  const labels = kind === 'idea' ? manifest : manifest.localization
  for (const locale of ['en', 'zh-CN'] as const) {
    const value = labels?.defaultLocale === locale
      ? (kind === 'idea' ? manifest.copy : manifest)
      : labels?.translations?.[locale]
    requireValue(
      copy[locale].title === (kind === 'idea' ? value?.title : value?.name) &&
        copy[locale].summary === (kind === 'theme' ? listing.descriptions?.[locale] : value?.description),
      'copy_mismatch', path,
    )
  }
  const meta = { schemaVersion: 1 as const, kind, slug, author, license, tags, version, copy }
  const base = {
    ...meta,
    id: [kind, source.sourceId, slug].join('/'),
    source: origin,
    updatedAt: await tree.changedAt(dir),
  }
  let item: Item
  if (kind === 'plugin') {
    // A catalog listing cannot grant installation authority. Pin the separately inspected
    // package digest to its exact manifest and expose only the digest-only view.
    const pin = policy.marketplacePlugins.find((p) => p.manifestSha256 === sha256(bytes))
    requireValue(pin && listing.source, 'unreviewed_release', path, '', true)
    item = {
      ...base, kind,
      data: {
        name: manifest.packageName, pluginId: slug, pluginKind: manifest.kind,
        distTag: 'latest', integrity: pin.integrity, capabilities: pin.capabilities,
        runtimeApi: manifest.runtimeApi, permissions: manifest.permissions, evidence: 'digest-only',
      },
    }
  } else if (kind === 'idea') {
    const entry: Entry = {
      ...meta, target: { mode: 'draft', files: { en: 'prompts/en.md', 'zh-CN': 'prompts/zh-CN.md' } },
    }
    const draft = await idea(tree, dir, entry)
    const pluginId = Object.hasOwn(policy.marketplaceIdeas, slug) ? policy.marketplaceIdeas[slug] : undefined
    requireValue(pluginId || (!manifest.form && !manifest.action), 'unsupported_idea', path)
    item = {
      ...base, kind,
      data: pluginId ? { mode: 'registered', pluginId, ideaId: slug } : draft,
    }
  } else {
    const entry: Entry = { ...meta, target: { directory: 'package' } }
    if (kind === 'pet') {
      item = { ...base, kind, data: await pet(tree, dir, entry, stage) }
    } else {
      const data = await theme(tree, dir, entry, stage)
      if (manifest.preview) {
        entry.preview = {
          file: manifest.preview,
          alt: { en: copy.en.title, 'zh-CN': copy['zh-CN'].title },
        }
      }
      const image = await preview(tree, dir, entry, stage)
      item = { ...base, kind, data, ...(image && { preview: image }) }
    }
  }
  return schema<Item>('market-item', item, path)
}
