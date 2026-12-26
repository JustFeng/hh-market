import { mkdir, mkdtemp, rename, rm, readFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type Settings,
  type Snapshot,
  type Pointer,
  type Run,
  type Override,
  requireValue,
  MarketError,
} from '../model.ts'
import { policy } from '../config.ts'
import { atomic, immutable, missing, optional, readJson, saveJson } from '../files.ts'
import { hashJson, jsonBytes, parseJson, sha256 } from '../verify/inputs.ts'
import { branchHead } from '../sources/git.ts'
import { compile, readSnapshot, verifiedObject } from './snapshot.ts'
import { type Ledger, emptyLedger, emptySnapshot } from './merge.ts'
import { issuePointer, provision, readTrust, verifyPointer } from './trust.ts'

export type Inventory = {
  id: string
  version: string
  review: 'unknown' | 'rejected'
  visibility: Override['visibility']
  pin: number | null
  lastRunId: string
}
export type ActiveState = {
  pointer?: Pointer
  history: Pointer[]
  snapshot: Snapshot
  ledger: Ledger
  inventory: Inventory[]
  governanceCommit?: string
  completedRun?: Run
  expired: boolean
  rawHash?: string
}
type Publication = Omit<ActiveState, 'snapshot' | 'expired' | 'rawHash' | 'pointer'> & {
  pointer: Pointer
}
type Watermark = { sequence: number; hash: string }
const pathFor = (s: Settings, hash: string) => join(s.privateDir, 'publications', hash + '.json')
const marker = (s: Settings) => join(s.privateDir, 'high-water.json')
const current = (s: Settings) => join(s.registry, 'current.json')

export async function activeState(s: Settings): Promise<ActiveState> {
  const bytes = await optional(current(s))
  const water = await readJson<Watermark>(marker(s))
  if (!bytes) {
    requireValue(!water, 'missing_pointer')
    return {
      snapshot: emptySnapshot(),
      ledger: emptyLedger(),
      inventory: [],
      expired: false,
      history: [],
    }
  }
  const pointer = parseJson<Pointer>(bytes, 'current.json')
  const hash = sha256(bytes)
  const trust = await readTrust(s)
  verifyPointer(pointer, trust, water?.sequence ?? 1, Date.now(), true)
  requireValue(!water || pointer.sequence !== water.sequence || water.hash === hash, 'rollback')
  const meta = await readJson<Publication>(pathFor(s, hash))
  requireValue(meta && hashJson(meta.pointer) === hashJson(pointer), 'missing_publication')
  const snapshot = await readSnapshot(s.registry, pointer)
  return { ...meta, snapshot, expired: Date.parse(pointer.expiresAt) <= Date.now(), rawHash: hash }
}

export async function priorSnapshot(s: Settings, active: ActiveState, revision: string) {
  const pointer = active.history.find((p) => p.revision === revision)
  requireValue(pointer, 'unknown_revision')
  verifyPointer(pointer, await readTrust(s), 1, Date.now(), true)
  return readSnapshot(s.registry, pointer)
}

async function storeSnapshot(s: Settings, compiled: ReturnType<typeof compile>, stage: string) {
  for (const ref of compiled.objects.values()) {
    // Existing objects are verified during the mandatory snapshot readback below.
    const path = join(s.registry, ref.path)
    const stat = await lstat(path).catch((error) => {
      if (!missing(error)) throw error
    })
    if (stat) requireValue(stat.isFile(), 'immutable_conflict')
    else await immutable(path, await verifiedObject(stage, ref))
  }
  const root = join(s.registry, 'snapshots')
  const final = join(root, compiled.revision)
  await mkdir(root, { recursive: true, mode: 0o700 })
  if (await optional(join(final, 'manifest.json'))) {
    for (const [path, bytes] of compiled.files)
      requireValue((await readFile(join(final, path))).equals(bytes), 'immutable_conflict')
    return
  }
  const staging = await mkdtemp(join(root, '.pending-'))
  try {
    for (const [path, bytes] of compiled.files) await immutable(join(staging, path), bytes)
    await rename(staging, final)
  } finally {
    await rm(staging, { force: true, recursive: true })
  }
}

export async function publish(
  s: Settings,
  previous: ActiveState,
  compiled: ReturnType<typeof compile>,
  ledger: Ledger,
  inventory: Inventory[],
  run: Run,
  stage: string,
  governanceCommit: string,
) {
  const { trust, signer } = await provision(s)
  const sequence = (previous.pointer?.sequence ?? 0) + 1
  const pointer = issuePointer(compiled.revision, compiled.manifestSha256, sequence, trust, signer)
  await storeSnapshot(s, compiled, stage)
  verifyPointer(pointer, trust, sequence)
  await readSnapshot(s.registry, pointer)

  const history =
    run.state === 'passed'
      ? [pointer, ...previous.history.filter((p) => p.revision !== pointer.revision)].slice(
          0,
          policy.retainSnapshots,
        )
      : previous.history
  const state: Publication = {
    pointer,
    ledger,
    inventory,
    governanceCommit,
    completedRun: { ...run, revision: pointer.revision },
    history,
  }
  const hash = sha256(jsonBytes(pointer))
  // The pointer selects a matching private journal. A crash before the rename cannot activate this journal.
  await saveJson(pathFor(s, hash), state)
  await atomic(current(s), jsonBytes(pointer), false, async () => {
    if ((await branchHead(s.governanceRepo, s.governanceRef)) !== governanceCommit)
      throw new MarketError('governance_changed')
    const oldBytes = await optional(current(s))
    requireValue((oldBytes && sha256(oldBytes)) === previous.rawHash, 'pointer_changed')
  })
  requireValue(sha256(await readFile(current(s))) === hash, 'pointer_changed')
  await saveJson(marker(s), { hash, sequence })
  return pointer
}
