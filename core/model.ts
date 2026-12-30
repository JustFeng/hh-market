export const kinds = ['idea', 'pet', 'theme', 'plugin'] as const
export type Kind = (typeof kinds)[number]
export type Mode = 'check' | 'publish'
export type Pair<T> = { en: T; 'zh-CN': T }
export type Source = {
  sourceId: string
  kind: Kind
  repo: string
  ref: string
  format?: 'marketplace'
  directory?: string
  indexPath?: string
  rawBaseUrl?: string
  root: string
  adapter: 'git-idea' | 'git-pet' | 'git-theme' | 'git-npm'
}
export type FileRef = { path: string; sha256: string; bytes: number; mediaType: string }
export type DigestRef = Pick<FileRef, 'path' | 'sha256'>
export type Meta = {
  schemaVersion: 1
  kind: Kind
  slug: string
  version: string
  author: string
  copy: Pair<{ title: string; summary: string; description?: string }>
  tags: string[]
  license?: string
}
export type IdeaRef = { mode: 'registered'; pluginId: string; ideaId: string }
export type Entry = Meta & {
  preview?: { file: string; alt: Pair<string> }
  target:
    | IdeaRef
    | { mode: 'draft'; files: Pair<string> }
    | { directory: 'package' }
    | { lock: 'release.lock.json' }
}
export type Resource = { manifestId: string; contentDigest: string; archive: FileRef }
export type PluginData = {
  name: string
  pluginId: string
  pluginKind: 'extension' | 'channel'
  distTag: string
  integrity: string
  runtimeApi?: string
  permissions: string[]
  capabilities: string[]
  os?: string[]
  cpu?: string[]
  node?: string
  evidence: 'reviewed-build' | 'digest-only' | 'provenance'
  codeCommit?: string
}
export type Item = Meta & {
  id: string
  source: { sourceId: string; commit: string; path: string; publicUrl?: string }
  updatedAt: string
  pin?: number
  preview?: { image: FileRef; alt: Pair<string> }
} & (
    | { kind: 'idea'; data: IdeaRef | { mode: 'draft'; text: Pair<string> } }
    | { kind: 'pet'; data: Resource & { schemaVersion: 1 | 2; poster: FileRef } }
    | { kind: 'theme'; data: Resource & { variants: ('light' | 'dark')[] } }
    | { kind: 'plugin'; data: PluginData }
  )
export type ReleaseLock = {
  schemaVersion: 1
  name: string
  pluginId: string
  version: string
  integrity: string
  distTag: string
  codeCommit?: string
  codeRepo?: string
  tag?: string
}
export type ApprovedBuild = Required<ReleaseLock> & { sourceId: string; file: string }
export type Override = {
  id: string
  visibility: 'normal' | 'hidden' | 'withdrawn'
  pin: number | null
  reason: string
  updatedAt: string
}
export type RecordItem = {
  item: Item
  availability: 'ready' | 'view-only'
  visibility: 'normal' | 'hidden'
}
export type Pointer = {
  schemaVersion: 1
  registryId: string
  revision: string
  sequence: number
  manifestSha256: string
  issuedAt: string
  expiresAt: string
  keyId: string
  signature: string
}
export type Manifest = {
  schemaVersion: 1
  registryId: string
  revision: string
  indexes: (DigestRef & { kind: Kind; count: number })[]
  unlisted: DigestRef
  withdrawn: DigestRef
}
export type Snapshot = { records: Map<string, RecordItem>; withdrawn: Set<string> }
export type Issue = { id?: string; file: string; pointer: string; code: string }
export type Counts = {
  checked: number
  ready: number
  viewOnly: number
  hidden: number
  withdrawn: number
  rejected: number
}
export type SourceReport = Pick<Source, 'sourceId' | 'repo' | 'ref'> & {
  transport: 'remote-index' | 'local-git'
  commit?: string
  indexUrl?: string
  indexSha256?: string
  commitSource?: 'index-digest'
}
export type Run = {
  runId: string
  state: 'queued' | 'running' | 'passed' | 'partial' | 'failed'
  sourceId?: string
  commit?: string
  revision?: string
  governanceCommit?: string
  sources?: SourceReport[]
  counts: Counts
  issues: Issue[]
}
export type Request = { sourceId?: string; mode: Mode; idempotencyKey: string }
export type ListOptions = { sourceId?: string; cursor?: string; limit?: number }
export type RunPage = { items: Run[]; nextCursor: string | null }
export type Options = {
  home?: string
  offline?: boolean
  sourceRoot?: string
  sourcePaths?: Record<string, string>
  sources?: Source[]
  governanceRepo?: string
  governanceRef?: string
  registryUrl?: string
  sourceRefs?: Record<string, string>
  approvedBuilds?: ApprovedBuild[]
}
export type Settings = {
  home: string
  privateDir: string
  registry: string
  paths: Record<string, string>
  sources: Source[]
  governanceRepo: string
  governanceRef: string
  registryUrl?: string
  approvedBuilds: ApprovedBuild[]
}
export class MarketError extends Error {
  readonly code: string
  readonly file: string
  readonly pointer: string
  readonly quarantine: boolean
  constructor(code: string, file = 'market.json', pointer = '', quarantine = false) {
    super(code)
    this.name = 'MarketError'
    this.code = code
    this.file = file
    this.pointer = pointer
    this.quarantine = quarantine
  }
}
export function requireValue(
  ok: unknown,
  code: string,
  file?: string,
  pointer?: string,
  quarantine?: boolean,
): asserts ok {
  if (!ok) throw new MarketError(code, file, pointer, quarantine)
}
