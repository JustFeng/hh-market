import { join, extname } from 'node:path'
import sharp from 'sharp'
import { zipSync } from 'fflate'
import { type FileRef, type Entry, type Item, requireValue, MarketError } from '../model.ts'
import { immutable } from '../files.ts'
import type { SourceTree } from '../sources/tree.ts'
import { parseJson, hashJson, sha256, compare } from '../verify/inputs.ts'
import { petGrids, petManifestSchema, petAssetsMaxBytes } from '../verify/harness/pet.ts'
import { validatePetAtlas } from '../verify/harness/pet-media.ts'
import {
  themeImageType,
  validThemeDimensions,
  themeResources,
  themeSchema,
  themeMaxImages,
  themeZipMaxBytes,
} from '../verify/harness/theme.ts'

export const mediaTypes: Record<string, string> = {
  zip: 'application/zip',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

export async function putObject(stage: string, bytes: Buffer, ext: string): Promise<FileRef> {
  const hash = sha256(bytes)
  const path = 'objects/' + hash + '.' + ext
  await immutable(join(stage, path), bytes)
  return { path, sha256: hash, bytes: bytes.length, mediaType: mediaTypes[ext]! }
}

async function verifyImage(path: string, bytes: Buffer) {
  const ext = extname(path).slice(1)
  const format = themeImageType(bytes)
  requireValue(format && mediaTypes[ext] === 'image/' + format, 'invalid_image', path)
  try {
    const image = sharp(bytes, { limitInputPixels: 16777216, failOn: 'warning' })
    const { width, height, format: detected, pages = 1 } = await image.metadata()
    requireValue(
      format === detected &&
        validThemeDimensions(width, height) &&
        pages * width * height <= 64000000,
      'invalid_image',
    )
    await image.raw().toBuffer()
    return ext
  } catch {
    throw new MarketError('invalid_image', path)
  }
}

export async function preview(tree: SourceTree, dir: string, entry: Entry, stage: string) {
  if (!entry.preview) return
  const path = dir + '/' + entry.preview.file
  const bytes = await tree.read(path, petAssetsMaxBytes)
  const ext = await verifyImage(path, bytes)
  return { image: await putObject(stage, bytes, ext), alt: entry.preview.alt }
}

async function bundle(
  tree: SourceTree,
  base: string,
  manifestFile: string,
  metadata: Buffer,
  manifest: unknown,
  names: string[],
  stage: string,
  pet: boolean,
) {
  const max = pet ? petAssetsMaxBytes : themeZipMaxBytes
  const paths = tree.paths(base).filter((p) => p !== 'listing.json' || !tree.marketplace?.size).sort(compare)
  requireValue(
    paths.length === names.length + 1 &&
      names.every((n) => /^assets\/[\w-]+\.[a-z]+$/.test(n) && paths.includes(n)),
    'unexpected_asset',
    base + '/' + manifestFile,
  )
  let size = pet ? 0 : metadata.length
  for (const name of names) {
    size += tree.size(base + '/' + name)
    requireValue(size <= max, 'assets_too_large', base + '/' + name)
  }
  const files: Record<string, Buffer> = {}
  const digests = []
  for (const name of names.sort(compare)) {
    const path = base + '/' + name
    const bytes = await tree.read(path, max)
    if (!pet) await verifyImage(path, bytes)
    files[name] = bytes
    digests.push({ path: name, sha256: sha256(bytes) })
  }
  // All asset paths sort before either root manifest in the signed v1 archives.
  files[manifestFile] = metadata
  const contentDigest = hashJson({ manifest, files: digests })
  const pure = !pet && names.length === 0
  // A fixed DOS timestamp and sorted entries keep archives reproducible across runs.
  const bytes = pure
    ? metadata
    : Buffer.from(zipSync(files, { mtime: new Date(2000, 0, 1), level: 6 }))
  requireValue(bytes.length <= max, 'archive_too_large', base + '/' + manifestFile)
  const archive = await putObject(stage, bytes, pure ? 'json' : 'zip')
  return { contentDigest, archive, files }
}

export async function pet(
  tree: SourceTree,
  dir: string,
  entry: Entry,
  stage: string,
  image?: FileRef,
): Promise<Extract<Item, { kind: 'pet' }>['data']> {
  const base = tree.marketplace?.has(entry.slug) ? dir : dir + '/package'
  const file = base + '/pet.json'
  const metadata = await tree.read(file)
  const parsed = petManifestSchema.safeParse(parseJson(metadata, file))
  requireValue(parsed.success, 'invalid_pet', file)
  const manifest = parsed.data
  requireValue(manifest.id !== 'hi', 'builtin_conflict', file, '/id')
  requireValue(manifest.version === entry.version, 'version_mismatch', file, '/version')
  const def = manifest.pet
  const grids = petGrids(def)
  const { files, archive, contentDigest } = await bundle(
    tree,
    base,
    'pet.json',
    metadata,
    manifest,
    grids.map((g) => g.atlas),
    stage,
    true,
  )
  for (const grid of grids) {
    try {
      validatePetAtlas(files[grid.atlas]!, { ...def, ...grid })
    } catch {
      throw new MarketError('invalid_atlas', base + '/' + grid.atlas)
    }
  }
  let poster = image
  if (!poster) {
    const atlas = files[def.atlas]!
    const gif = def.atlas.endsWith('.gif')
    const png = await sharp(atlas, {
      limitInputPixels: 16000000,
      ...(gif ? { page: def.posterFrame } : {}),
    })
      .extract({
        left: gif ? 0 : (def.posterFrame % def.columns) * def.frameWidth,
        top: gif ? 0 : Math.floor(def.posterFrame / def.columns) * def.frameHeight,
        width: def.frameWidth,
        height: def.frameHeight,
      })
      .png()
      .toBuffer()
    poster = await putObject(stage, png, 'png')
  }
  return {
    manifestId: manifest.id,
    archive,
    contentDigest,
    schemaVersion: def.schemaVersion,
    poster,
  }
}

export async function theme(
  tree: SourceTree,
  dir: string,
  entry: Entry,
  stage: string,
): Promise<Extract<Item, { kind: 'theme' }>['data']> {
  const base = tree.marketplace?.has(entry.slug) ? dir : dir + '/package',
    file = base + '/theme.json'
  const metadata = await tree.read(file)
  const parsed = themeSchema.safeParse(parseJson(metadata, file))
  requireValue(parsed.success, 'invalid_theme', file)
  const manifest = parsed.data
  requireValue(manifest.id !== 'official-default', 'builtin_conflict', file, '/id')
  requireValue(manifest.version === entry.version, 'version_mismatch', file, '/version')
  const names = [...themeResources(manifest)]
  requireValue(names.length <= themeMaxImages, 'too_many_images', file)
  const { archive, contentDigest } = await bundle(
    tree,
    base,
    'theme.json',
    metadata,
    manifest,
    names,
    stage,
    false,
  )
  return {
    manifestId: manifest.id,
    archive,
    contentDigest,
    variants: (['light', 'dark'] as const).filter((v) => manifest[v]),
  }
}
