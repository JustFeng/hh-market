import { Ajv2020 } from 'ajv/dist/2020.js'
import formats from 'ajv-formats'
import api from '../../contracts/v1/admin.openapi.json' with { type: 'json' }
import override from '../../contracts/v1/override.schema.json' with { type: 'json' }
import run from '../../contracts/v1/run.schema.json' with { type: 'json' }
import stats from '../../contracts/v1/stats.schema.json' with { type: 'json' }
import { ApiError, requireInput } from './errors.ts'

export type SyncInput = { sourceId?: string; mode: 'check' | 'publish' }
export type Item = {
  id: string
  version: string
  review?: 'pending' | 'approved' | 'rejected' | 'unknown'
  lastRunId: string
  visibility: 'normal' | 'hidden' | 'withdrawn'
  pin: number | null
}
export type OverrideInput = Pick<Item, 'visibility' | 'pin'> & { reason: string }
export type Override = OverrideInput & { id: string; updatedAt: string }
export type StatsEvent = { id: string; version: string; event: 'download' | 'install' | 'update' }
export type Page<T> = { items: T[]; nextCursor: string | null }
export type Run = {
  runId: string
  state: 'queued' | 'running' | 'passed' | 'partial' | 'failed'
  sourceId?: string
  commit?: string
  revision?: string
  governanceCommit?: string
  sources?: import('../../core/model.ts').SourceReport[]
  counts: Record<'checked' | 'ready' | 'viewOnly' | 'hidden' | 'withdrawn' | 'rejected', number>
  issues: { id?: string; file: string; pointer: string; code: string }[]
}

export interface SyncAdapter {
  enqueueSync(input: SyncInput & { idempotencyKey: string }): Promise<{ runId: string }>
  getRun(runId: string): Promise<Run | null | undefined>
  listRuns(filter: { sourceId?: string; cursor?: string; limit?: number }): Promise<Page<Run>>
}

export interface Catalog {
  // Include pending and withdrawn entries. Only return verified publications in isPublished.
  items(): Promise<Item[]>
  isPublished(id: string, version: string): Promise<boolean>
  active?(): Promise<{ revision: string; governanceCommit: string; expiresAt: string } | null>
}

const ajv = new Ajv2020({ strict: true, ownProperties: true })
formats.default(ajv)
ajv.addSchema(stats)
const { schemas } = api.components
export const valid = {
  sync: ajv.compile<SyncInput>(schemas.SyncInput),
  override: ajv.compile<OverrideInput>(schemas.OverrideInput),
  record: ajv.compile<Override>(override),
  event: ajv.compile<StatsEvent>({ $ref: stats.$id + '#/$defs/Event' }),
  day: ajv.compile(stats.$defs.Day),
  item: ajv.compile(schemas.ManagedItem),
  id: ajv.compile(schemas.ManagedItem.properties.id),
  source: ajv.compile(schemas.SyncInput.properties.sourceId),
  run: ajv.compile<Run>(run),
  uuid: ajv.compile(run.properties.runId),
}

export function checkedRun(value: unknown) {
  if (!valid.run(value)) throw new ApiError(503)
  return value
}

export function query(params: URLSearchParams, allowed: string[]) {
  const result: Record<string, string> = Object.create(null)
  for (const [key, value] of params) {
    requireInput(allowed.includes(key) && !(key in result) && (value || key === 'q'))
    result[key] = value
  }
  if (result.limit) requireInput(/^(?:[1-9]\d?|100)$/.test(result.limit))
  if (result.kind) requireInput(['idea', 'pet', 'theme', 'plugin'].includes(result.kind))
  if (result.sourceId) requireInput(valid.source(result.sourceId))
  return result
}

export function cursor(parts: string[]) {
  return Buffer.from(JSON.stringify(parts)).toString('base64url')
}

export function parseCursor(value: string, filter: string, length: number): string[] {
  let decoded
  try {
    decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
  } catch {
    throw new ApiError(400)
  }
  requireInput(Array.isArray(decoded) && decoded.length === length && decoded[0] === filter &&
    decoded.every(x => typeof x === 'string') && cursor(decoded) === value)
  return decoded
}
