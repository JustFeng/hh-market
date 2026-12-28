import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { MarketError, type Settings, type Run, type Snapshot } from './model.ts'
import { governance } from './sources/governance.ts'
import { collect, type Scan } from './sources/collect.ts'
import { compile } from './index/snapshot.ts'
import { type Inventory, activeState, priorSnapshot, publish } from './index/publish.ts'
import { merge, govern, summarize, rollbackSelection } from './index/merge.ts'

export type Job = { runId: string; mode: 'check' | 'publish'; sourceId?: string; rollback?: string }
function inventoryFor(
  previous: Inventory[],
  candidate: Snapshot,
  publicState: Snapshot,
  run: Run,
  scans: Scan[],
) {
  const inventory = new Map(previous.map((item) => [item.id, item]))
  const rejected = new Set(run.issues.map((i) => i.id))
  for (const value of candidate.records.values()) {
    const { item } = value
    const active = publicState.records.get(item.id)
    if (
      !run.sourceId ||
      item.source.sourceId === run.sourceId ||
      !inventory.has(item.id) ||
      !active
    ) {
      inventory.set(item.id, {
        id: item.id,
        version: item.version,
        visibility: active?.visibility ?? 'withdrawn',
        review: rejected.has(item.id) ? 'rejected' : 'unknown',
        pin: active?.item.pin ?? null,
        lastRunId: run.runId,
      })
    }
  }
  for (const scan of scans)
    for (const [id, version] of scan.rejectedVersions) {
      if (!publicState.records.has(id))
        inventory.set(id, {
          id,
          version,
          review: 'rejected',
          visibility: 'normal',
          pin: null,
          lastRunId: run.runId,
        })
    }
  for (const [id, old] of inventory)
    if (publicState.withdrawn.has(id))
      inventory.set(id, { ...old, pin: null, visibility: 'withdrawn', lastRunId: run.runId })
  return [...inventory.values()]
}

export async function perform(s: Settings, job: Job, run: Run): Promise<Run> {
  const active = await activeState(s)
  if (active.completedRun?.runId === job.runId) return active.completedRun
  const before = await governance(s)
  await mkdir(s.privateDir, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(s.privateDir, 'stage-'))
  try {
    const scans = await collect(s, active.snapshot, stage, active.ledger, job.sourceId)
    run.sources = scans.map((scan) => scan.report)
    if (job.sourceId && scans[0]?.report.commit) run.commit = scans[0].report.commit
    const merged = merge(active.snapshot, scans, active.ledger, active.expired)
    if (
      scans.some((scan) => scan.report.transport === 'remote-index' && !scan.complete) ||
      (!active.pointer && !scans.some((scan) => scan.complete))
    ) {
      return {
        ...run,
        state: 'failed',
        governanceCommit: before.commit,
        issues: merged.issues,
        counts: summarize(merged, merged.checked, merged.rejected),
      }
    }
    const candidate = job.rollback
      ? rollbackSelection(await priorSnapshot(s, active, job.rollback), merged, active.snapshot)
      : merged
    if (job.rollback) delete merged.ledger.itemHashes
    let controls = before
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) controls = await governance(s)
      const next = govern(candidate, controls.overrides)
      const compiled = compile(next)
      const result: Run = {
        ...run,
        state: merged.issues.length ? 'partial' : 'passed',
        governanceCommit: controls.commit,
        counts: summarize(next, merged.checked, merged.rejected),
        issues: merged.issues,
      }
      if (job.mode === 'check') return result
      const inventory = inventoryFor(active.inventory, candidate, next, result, scans)
      try {
        const pointer = await publish(
          s,
          active,
          compiled,
          merged.ledger,
          inventory,
          result,
          stage,
          controls.commit,
        )
        return { ...result, revision: pointer.revision }
      } catch (error) {
        if (!(error instanceof MarketError) || error.code !== 'governance_changed') throw error
      }
    }
    throw new MarketError('governance_changed')
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
