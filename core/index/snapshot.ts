import { readFile, lstat } from 'node:fs/promises'
import { join, extname } from 'node:path'
import {
  kinds,
  requireValue,
  type Item,
  type Snapshot,
  type Manifest,
  type DigestRef,
  type FileRef,
  type RecordItem,
  type Pointer,
} from '../model.ts'
import { compare, hashJson, jsonBytes, parseJson, schema, sha256 } from '../verify/inputs.ts'
import { mediaTypes } from '../adapters/media.ts'
import { emptySnapshot } from './merge.ts'
import { policy } from '../config.ts'

type DetailRef = {
  detailPath: string
  detailSha256: string
  availability: RecordItem['availability']
}
type RevisionEntry = Pick<RecordItem, 'visibility' | 'availability'> & {
  id: string
  detailSha256: string
}
type Card = ReturnType<typeof summary>

function order(a: Item, b: Item) {
  return (
    (a.pin ?? Number.MAX_SAFE_INTEGER) - (b.pin ?? Number.MAX_SAFE_INTEGER) ||
    compare(b.updatedAt, a.updatedAt) ||
    compare(a.id, b.id)
  )
}
function revisionOf(registryId: string, items: RevisionEntry[], withdrawn: string[]) {
  items.sort((a, b) => compare(a.id, b.id))
  return hashJson({ schemaVersion: 1, registryId, items, withdrawn })
}

function summary(item: Item, link: DetailRef) {
  const { id, version, copy, tags, author, updatedAt, pin, preview } = item
  function short({ title, summary }: Item['copy']['en']) {
    return { title, summary }
  }
  return {
    id,
    version,
    copy: { en: short(copy.en), 'zh-CN': short(copy['zh-CN']) },
    tags,
    author,
    updatedAt,
    ...(pin && { pin }),
    ...(preview && { thumbnail: preview.image }),
    ...link,
  }
}
export function resources(item: Item) {
  const refs: FileRef[] = []
  if (item.preview) refs.push(item.preview.image)
  if (item.kind === 'pet' || item.kind === 'theme') refs.push(item.data.archive)
  if (item.kind === 'pet') refs.push(item.data.poster)
  return refs
}
export function compile(snapshot: Snapshot) {
  const registryId = policy.registryId
  const files = new Map<string, Buffer>()
  const objects = new Map<string, FileRef>()
  function emit(path: string, value: unknown): DigestRef {
    const bytes = jsonBytes(value)
    files.set(path, bytes)
    return { path, sha256: sha256(bytes) }
  }
  const refs: RevisionEntry[] = []
  const hidden: Record<string, DetailRef> = {}
  const cards = new Map(kinds.map((kind) => [kind, [] as Card[]]))
  const withdrawn = [...snapshot.withdrawn].sort(compare)
  const ordered = [...snapshot.records.values()].sort((a, b) => order(a.item, b.item))
  for (const { item, availability, visibility } of ordered) {
    schema('market-item', item)
    requireValue(!snapshot.withdrawn.has(item.id), 'withdrawn_collision')
    const { path, sha256: detailSha256 } = emit('items/' + item.id + '.json', item)
    const link = { detailPath: path, detailSha256, availability }
    refs.push({ id: item.id, detailSha256, availability, visibility })
    if (visibility === 'hidden') hidden[item.id] = link
    else cards.get(item.kind)!.push(summary(item, link))
    for (const ref of resources(item)) objects.set(ref.path, ref)
  }
  const revision = revisionOf(registryId, refs, withdrawn)
  const frame = { schemaVersion: 1 as const, revision }
  const indexes = kinds.map((kind) => {
    const items = cards.get(kind)!
    const link = emit(kind + '/index.json', schema('index', { ...frame, kind, items }))
    return { kind, ...link, count: items.length }
  })
  const unlisted = emit('unlisted.json', schema('manifest#Unlisted', { ...frame, items: hidden }))
  const removed = emit(
    'withdrawn.json',
    schema('manifest#Withdrawn', { ...frame, items: withdrawn }),
  )
  const manifest = { ...frame, registryId, indexes, unlisted, withdrawn: removed }
  const manifestSha256 = emit('manifest.json', schema('manifest', manifest)).sha256
  return { files, objects, revision, manifestSha256 }
}

export async function verifiedBytes(root: string, ref: DigestRef, max = 16 * 1024 * 1024) {
  const path = join(root, ref.path)
  const info = await lstat(path)
  requireValue(info.isFile() && info.size > 0 && info.size <= max, 'invalid_object')
  const bytes = await readFile(path)
  requireValue(sha256(bytes) === ref.sha256, 'integrity_mismatch')
  return bytes
}

export async function verifiedObject(root: string, ref: FileRef) {
  const ext = extname(ref.path).slice(1)
  requireValue(
    ref.path === 'objects/' + ref.sha256 + '.' + ext && mediaTypes[ext] === ref.mediaType,
    'invalid_object',
  )
  const bytes = await verifiedBytes(root, ref, ref.bytes)
  requireValue(bytes.length === ref.bytes, 'invalid_object')
  return bytes
}

export async function readSnapshot(root: string, pointer: Pointer): Promise<Snapshot> {
  schema('current', pointer, 'current.json')
  const { revision, registryId } = pointer
  const base = join(root, 'snapshots', revision)
  async function load<T>(ref: DigestRef, type: string) {
    return schema<T>(type, parseJson(await verifiedBytes(base, ref), ref.path), ref.path)
  }
  const manifest = await load<Manifest>(
    { path: 'manifest.json', sha256: pointer.manifestSha256 },
    'manifest',
  )
  requireValue(
    manifest.revision === revision && manifest.registryId === registryId,
    'invalid_catalog',
  )
  const state = emptySnapshot()
  const removed = await load<{ revision: string; items: string[] }>(
    manifest.withdrawn,
    'manifest#Withdrawn',
  )
  const hidden = await load<{ revision: string; items: Record<string, DetailRef> }>(
    manifest.unlisted,
    'manifest#Unlisted',
  )
  requireValue(removed.revision === revision && hidden.revision === revision, 'invalid_catalog')
  for (const id of removed.items) state.withdrawn.add(id)
  const seen = new Set<string>()
  const records: RevisionEntry[] = []
  async function detail(id: string, link: DetailRef, visibility: RecordItem['visibility']) {
    requireValue(
      !state.withdrawn.has(id) &&
        !state.records.has(id) &&
        link.detailPath === 'items/' + id + '.json',
      'invalid_catalog',
    )
    const item = await load<Item>(
      { path: link.detailPath, sha256: link.detailSha256 },
      'market-item',
    )
    requireValue(
      item.id === id && id === [item.kind, item.source.sourceId, item.slug].join('/'),
      'invalid_catalog',
    )
    requireValue(
      item.kind !== 'plugin' ||
        item.data.evidence !== 'digest-only' ||
        link.availability === 'view-only',
      'invalid_catalog',
    )
    state.records.set(id, { item, availability: link.availability, visibility })
    records.push({
      id,
      detailSha256: link.detailSha256,
      visibility,
      availability: link.availability,
    })
    for (const ref of resources(item)) {
      const key = hashJson(ref)
      if (!seen.has(key)) {
        await verifiedObject(root, ref)
        seen.add(key)
      }
    }
    return item
  }
  for (const ref of manifest.indexes) {
    const index = await load<{ revision: string; kind: string; items: Card[] }>(ref, 'index')
    requireValue(
      index.kind === ref.kind && index.revision === revision && index.items.length === ref.count,
      'invalid_catalog',
    )
    let last: Item | undefined
    for (const card of index.items) {
      const { detailPath, detailSha256, availability } = card
      const item = await detail(card.id, card, 'normal')
      requireValue(
        item.kind === ref.kind &&
          hashJson(card) === hashJson(summary(item, { detailPath, detailSha256, availability })) &&
          (!last || order(last, item) < 0),
        'invalid_catalog',
      )
      last = item
    }
  }
  for (const [id, link] of Object.entries(hidden.items)) await detail(id, link, 'hidden')
  requireValue(
    revisionOf(registryId, records, removed.items.sort(compare)) === revision,
    'revision_mismatch',
  )
  return state
}
