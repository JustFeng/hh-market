import type { Counts, Item, Issue, Override, RecordItem, Snapshot } from '../model.ts'
import { hashJson } from '../verify/inputs.ts'
import { validationKey, type Scan } from '../sources/collect.ts'

export type Ledger = {
  commits: Record<string, string>
  validation: Record<string, string>
  itemHashes?: Record<string, Record<string, string>>
  fingerprints: Record<string, string>
  owners: Record<string, string>
  blocked: Record<string, string>
}
export const emptyLedger = (): Ledger => ({
  commits: {},
  validation: {},
  fingerprints: {},
  owners: {},
  blocked: {},
})
export const emptySnapshot = (): Snapshot => ({ records: new Map(), withdrawn: new Set() })
export const counts = (): Counts => ({
  checked: 0,
  ready: 0,
  viewOnly: 0,
  hidden: 0,
  withdrawn: 0,
  rejected: 0,
})

function targets(item: Item) {
  switch (item.kind) {
    case 'idea':
      return item.data.mode === 'registered'
        ? ['idea/' + item.data.pluginId + '/' + item.data.ideaId]
        : []
    case 'pet':
    case 'theme':
      return [item.kind + '/' + item.data.manifestId]
    case 'plugin':
      return ['npm/' + item.data.name, 'plugin/' + item.data.pluginId]
  }
}
function fingerprint(item: Item) {
  if (item.kind === 'pet' || item.kind === 'theme')
    return hashJson([item.data.manifestId, item.data.contentDigest, item.data.archive.sha256])
  if (item.kind === 'plugin')
    return hashJson([
      item.data.name,
      item.data.pluginId,
      item.data.integrity,
      item.data.codeCommit ?? null,
    ])
  return hashJson(item.data)
}
function stale(record: RecordItem): RecordItem {
  return { ...record, availability: 'view-only' }
}
export function merge(previous: Snapshot, scans: Scan[], original: Ledger, expired: boolean) {
  const ledger = structuredClone(original)
  const records = new Map(previous.records)
  const withdrawn = new Set(previous.withdrawn)
  const issues: Issue[] = scans.flatMap((scan) => scan.issues)
  const bySource = new Map(scans.map((s) => [s.source.sourceId, s]))
  const rejected = new Set<string>()
  function withdraw(id: string) {
    records.delete(id)
    withdrawn.add(id)
  }
  for (const [id, old] of previous.records) {
    const scan = bySource.get(old.item.source.sourceId)
    if (!scan) {
      if (expired) records.set(id, stale(old))
      continue
    }
    if (scan.quarantine.has(id)) {
      withdraw(id)
      continue
    }
    if (!scan.complete || scan.failed.has(id)) records.set(id, stale(old))
    else withdraw(id)
  }
  for (const scan of scans) {
    for (const id of scan.failed) rejected.add(id)
    for (const id of scan.quarantine) {
      withdraw(id)
      ledger.blocked[id] = previous.records.get(id)?.item.version ?? ledger.blocked[id] ?? ''
    }
    if (!scan.complete) continue
    ledger.commits[scan.source.sourceId] = scan.report.commit!
    ledger.validation[scan.source.sourceId] = validationKey(scan)
    ledger.itemHashes ??= {}
    ledger.itemHashes[scan.source.sourceId] = scan.itemHashes
    for (const item of scan.items) {
      const { id, version } = item
      const key = id + '@' + version
      const digest = fingerprint(item)
      const conflict = targets(item).some((t) => ledger.owners[t] && ledger.owners[t] !== id)
      const drift = ledger.fingerprints[key] && ledger.fingerprints[key] !== digest
      const blocked = ledger.blocked[id] === version
      if (conflict || drift || blocked) {
        scan.rejectedVersions.set(id, version)
        const code = conflict ? 'target_conflict' : drift ? 'version_drift' : 'quarantined'
        issues.push({ id, file: item.source.path, pointer: '/target', code })
        rejected.add(id)
        if (conflict) {
          const prior = previous.records.get(id)
          if (prior) {
            records.set(id, stale(prior))
            withdrawn.delete(id)
          }
        } else {
          ledger.blocked[id] = version
          withdraw(id)
        }
        continue
      }
      delete ledger.blocked[id]
      ledger.fingerprints[key] = digest
      for (const t of targets(item)) ledger.owners[t] = id
      const limited = item.kind === 'plugin' && item.data.evidence === 'digest-only'
      records.set(id, { item, visibility: 'normal', availability: limited ? 'view-only' : 'ready' })
      withdrawn.delete(id)
    }
  }
  const invalidSlugs = issues.filter((i) => i.code === 'invalid_slug').length
  return {
    ledger,
    records,
    withdrawn,
    issues,
    checked: scans.reduce((n, s) => n + s.checked, 0),
    rejected: rejected.size + invalidSlugs,
  }
}

// Rollbacks select previously verified bytes but retain all current safety decisions.
export function rollbackSelection(old: Snapshot, latest: Snapshot, active: Snapshot): Snapshot {
  const records = new Map<string, RecordItem>()
  const withdrawn = new Set([...old.withdrawn, ...active.withdrawn, ...latest.withdrawn])
  for (const [id, record] of old.records) {
    const current = latest.records.get(id)
    if (!current || withdrawn.has(id)) {
      withdrawn.add(id)
      continue
    }
    records.set(id, current.availability === 'view-only' ? stale(record) : record)
  }
  // A full safety scan can discover new entries that have never been published.
  for (const id of active.records.keys()) if (!records.has(id)) withdrawn.add(id)
  return { records, withdrawn }
}

export function govern(input: Snapshot, overrides: Map<string, Override>): Snapshot {
  const records = new Map<string, RecordItem>()
  const withdrawn = new Set(input.withdrawn)
  for (const rule of overrides.values()) if (rule.visibility === 'withdrawn') withdrawn.add(rule.id)
  for (const [id, record] of input.records) {
    if (withdrawn.has(id)) continue
    const rule = overrides.get(id)
    const { pin: _, ...unranked } = record.item
    const visibility = rule?.visibility === 'hidden' ? 'hidden' : 'normal'
    const item = visibility === 'normal' && rule?.pin ? { ...unranked, pin: rule.pin } : unranked
    records.set(id, { ...record, item, visibility })
  }
  return { records, withdrawn }
}

export function summarize(snapshot: Snapshot, checked: number, rejected: number): Counts {
  const result = { ...counts(), checked, rejected, withdrawn: snapshot.withdrawn.size }
  for (const record of snapshot.records.values()) {
    if (record.visibility === 'hidden') result.hidden++
    else if (record.availability === 'ready') result.ready++
    else result.viewOnly++
  }
  return result
}
