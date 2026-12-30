import { type Entry, type Item, type Settings, type Source, requireValue } from '../model.ts'
import { policy } from '../config.ts'
import { type SourceTree } from '../sources/tree.ts'
import { parseJson, schema } from '../verify/inputs.ts'
import { idea } from './idea.ts'
import { pet, theme, preview } from './media.ts'
import { plugin } from './plugin.ts'
import { normalizeMarketplace } from './marketplace.ts'

export function itemSource(source: Source, commit: string, path: string) {
  return {
    sourceId: source.sourceId,
    commit,
    path,
    ...(!source.rawBaseUrl && {
      publicUrl: 'https://github.com/' + source.repo + '/blob/' + commit + '/' + path,
    }),
  }
}

export async function normalize(
  settings: Settings,
  source: Source,
  tree: SourceTree,
  slug: string,
  stage: string,
  prior?: Item,
) {
  const dir = source.root + '/' + slug
  if (source.format === 'marketplace') {
    const origin = itemSource(source, tree.commit, dir + '/listing.json')
    return normalizeMarketplace(source, tree, slug, stage, origin)
  }
  const path = dir + '/market.json'
  const entry = schema<Entry>('source-entry', parseJson(await tree.read(path), path), path)
  requireValue(
    entry.kind === source.kind && entry.slug === slug,
    'identity_mismatch',
    path,
    '/slug',
  )
  requireValue(
    entry.tags.every((tag) => policy.tags.includes(tag)),
    'unknown_tag',
    path,
    '/tags',
  )
  const { target, preview: previewInput, ...fields } = entry
  const allowed = new Set(['market.json'])
  if (previewInput) allowed.add(previewInput.file)
  if ('mode' in target && target.mode === 'draft')
    for (const file of Object.values(target.files)) allowed.add(file)
  if ('lock' in target) allowed.add(target.lock)
  for (const file of tree.paths(dir)) {
    requireValue(
      allowed.has(file) || ('directory' in target && file.startsWith('package/')),
      'unexpected_file',
      dir + '/' + file,
    )
    tree.size(dir + '/' + file)
  }

  const display = await preview(tree, dir, entry, stage)
  const base = {
    ...fields,
    id: source.kind + '/' + source.sourceId + '/' + slug,
    source: itemSource(source, tree.commit, source.directory ? source.directory + '/' + path : path),
    updatedAt: await tree.changedAt(dir),
    ...(display && { preview: display }),
  }
  let item: Item
  switch (source.adapter) {
    case 'git-idea':
      item = { ...base, kind: 'idea', data: await idea(tree, dir, entry) }
      break
    case 'git-pet':
      item = { ...base, kind: 'pet', data: await pet(tree, dir, entry, stage, display?.image) }
      break
    case 'git-theme':
      item = { ...base, kind: 'theme', data: await theme(tree, dir, entry, stage) }
      break
    case 'git-npm':
      item = {
        ...base,
        kind: 'plugin',
        data: await plugin(
          settings,
          source,
          tree,
          dir,
          slug,
          entry.version,
          prior?.kind === 'plugin' ? prior.data : undefined,
        ),
      }
      break
  }
  return schema<Item>('market-item', item, path)
}
