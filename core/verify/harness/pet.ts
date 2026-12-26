// Adapted from hi harness. See NOTICE.md for source files, changes and license.
import { z } from 'zod'
import { pluginDisplayLocalizationSchema } from './localization.ts'
export const petAssetsMaxBytes = 20 * 1024 * 1024
type PetClip = { frames: number[]; durationsMs: number[] }
export const petAssetPathSchema = z
  .string()
  .max(200)
  .regex(/^[a-zA-Z0-9_/-]+\.(?:png|svg|gif)$/)
  .refine((path) => path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'))
const frameFields = {
  frames: z.array(z.number().int().min(0).max(255)).min(1).max(64),
  durationsMs: z.array(z.number().int().min(16).max(2000)).min(1).max(64),
}
const validTiming = (value: PetClip) =>
  value.frames.length === value.durationsMs.length &&
  value.durationsMs.reduce((a, b) => a + b, 0) <= 5000
const clip = z.strictObject(frameFields).refine(validTiming)
const forwardLook = z.union([
  z.number().int().nonnegative(),
  petAssetPathSchema.refine((path) => path.endsWith('.png') || path.endsWith('.gif')),
])
const legacyDefinition = z
  .strictObject({
    schemaVersion: z.literal(1),
    renderer: z.literal('sprite-sheet'),
    atlas: petAssetPathSchema.refine((path) => path.endsWith('.png')),
    columns: z.number().int().min(1).max(256),
    rows: z.number().int().min(1).max(256),
    frameWidth: z.number().int().min(1).max(4096),
    frameHeight: z.number().int().min(1).max(4096),
    posterFrame: z.number().int().min(0).max(255),
    clips: z.strictObject({
      idle: clip,
      working: clip,
      waiting: clip,
      failed: clip,
      review: clip,
      greet: clip,
      dragLeft: clip,
      dragRight: clip,
      sleeping: clip.optional(),
    }),
    lookDirections: z.array(z.number().int().min(0).max(255)).length(16).optional(),
    lookForward: forwardLook.optional(),
  })
  .refine((value) => {
    const count = value.columns * value.rows
    return (
      count <= 256 &&
      (typeof value.lookForward !== 'number' || value.lookForward < count) &&
      (typeof value.lookForward !== 'string' ||
        (value.lookForward !== value.atlas &&
          (count + 1) * value.frameWidth * value.frameHeight <= 16_000_000)) &&
      count * value.frameWidth * value.frameHeight <= 16_000_000 &&
      [
        value.posterFrame,
        ...Object.values(value.clips).flatMap((clip) => clip?.frames ?? []),
        ...(value.lookDirections ?? []),
      ].every((frame) => frame < count)
    )
  })
const grid = z.strictObject({
  atlas: petAssetPathSchema,
  columns: z.number().int().min(1).max(256),
  rows: z.number().int().min(1).max(256),
})
const sequenceFields = { ...frameFields, atlas: petAssetPathSchema.optional() }
const motion = z
  .strictObject({
    ...sequenceFields,
    variants: z.array(z.strictObject(sequenceFields).refine(validTiming)).max(63).optional(),
    selection: z.union([z.literal('random'), z.number().int().nonnegative()]).optional(),
  })
  .refine(validTiming)
  .refine((m) => typeof m.selection !== 'number' || m.selection <= (m.variants?.length ?? 0))
const multiDefinition = z
  .strictObject({
    ...grid.shape,
    schemaVersion: z.literal(2),
    renderer: z.literal('sprite-sheet'),
    frameWidth: z.number().int().min(1).max(4096),
    frameHeight: z.number().int().min(1).max(4096),
    posterFrame: z.number().int().nonnegative(),
    lookDirections: z.array(z.number().int().nonnegative()).length(16).optional(),
    lookForward: forwardLook.optional(),
    sheets: z.array(grid).max(31),
    clips: z.strictObject({
      idle: motion,
      working: motion,
      waiting: motion,
      failed: motion,
      review: motion,
      greet: motion,
      dragLeft: motion,
      dragRight: motion,
      sleeping: motion.optional(),
    }),
  })
  .refine((def) => {
    const grids = [def, ...def.sheets]
    const counts = new Map(grids.map((g) => [g.atlas, g.columns * g.rows]))
    const cells = [...counts.values()]
    return (
      counts.size === grids.length &&
      grids.every((g) => !g.atlas.endsWith('.gif') || g.rows === 1) &&
      cells.every((n) => n <= 256) &&
      cells.reduce((sum, n) => sum + n, 0) * def.frameWidth * def.frameHeight <= 16_000_000 &&
      (typeof def.lookForward !== 'number' || def.lookForward < def.rows * def.columns) &&
      (typeof def.lookForward !== 'string' ||
        (!counts.has(def.lookForward) &&
          (cells.reduce((sum, n) => sum + n, 0) + 1) * def.frameWidth * def.frameHeight <=
            16_000_000)) &&
      [def.posterFrame, ...(def.lookDirections ?? [])].every((n) => n < def.rows * def.columns) &&
      Object.values(def.clips).every(
        (m) =>
          !m ||
          [m, ...(m.variants ?? [])].every((seq) =>
            seq.frames.every((n) => n < (counts.get(seq.atlas ?? def.atlas) ?? 0)),
          ),
      )
    )
  })
export const petDefinitionSchema = z.union([legacyDefinition, multiDefinition])

const translations = z
  .record(
    z.string().max(64),
    z.strictObject({
      name: z.string().min(1).max(100),
      description: z.string().max(1000).optional(),
    }),
  )
  .refine((values) => {
    const keys = Object.keys(values)
    // Intl validates BCP 47 tags and deduplicates equivalent spellings, e.g. en-US and en-us.
    try {
      return keys.length <= 64 && Intl.getCanonicalLocales(keys).length === keys.length
    } catch {
      return false
    }
  })
export const petManifestSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  kind: z.literal('pet'),
  version: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/),
  contractVersion: z.literal(1),
  implementation: z.enum(['implemented', 'experimental']),
  name: z.string().min(1).max(100),
  description: z.string().max(1000).optional(),
  localization: pluginDisplayLocalizationSchema.optional(),
  translations: translations.optional(),
  pet: petDefinitionSchema,
})

export type PetDefinition = z.infer<typeof petDefinitionSchema>
export function petGrids(def: PetDefinition) {
  const grids: Array<{ atlas: string; columns: number; rows: number; animated?: boolean }> = [
    def,
    ...(def.schemaVersion === 2 ? def.sheets : []),
  ]
  if (typeof def.lookForward === 'string') {
    grids.push({
      atlas: def.lookForward,
      columns: 1,
      rows: 1,
      animated: def.lookForward.endsWith('.gif'),
    })
  }
  return grids
}
