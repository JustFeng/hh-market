import { mkdir, readdir, unlink, lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import lockfile from 'proper-lockfile'
import {
  type ListOptions,
  type Run,
  type RunPage,
  type Settings,
  type Request,
  requireValue,
  MarketError,
} from './model.ts'
import { isInside } from './config.ts'
import { project, digestPattern, schema, sha256, hashJson } from './verify/inputs.ts'
import { readJson, saveJson, missing } from './files.ts'
import { counts } from './index/merge.ts'
import { issue } from './sources/collect.ts'
import { perform, type Job } from './sync.ts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const ordinal = /^[0-9]{16}-[0-9a-f-]{36}$/
type Receipt = { fingerprint: string; runId: string; order: string }
export async function privateHome(s: Settings) {
  for (const dir of [s.home, s.privateDir]) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const stat = await lstat(dir)
    requireValue(
      stat.isDirectory() &&
        (!process.getuid || stat.uid === process.getuid()) &&
        !isInside(project, await realpath(dir)),
      'unsafe_home',
    )
    requireValue(
      process.platform === 'win32' || (stat.mode & 0o077) === 0,
      'unsafe_home_permissions',
    )
  }
}
export async function locked<T>(
  s: Settings,
  task: 'queue' | 'publish' | 'demo',
  action: () => Promise<T>,
) {
  await privateHome(s)
  const release = await lockfile.lock(join(s.privateDir, task), {
    realpath: false,
    stale: 60000,
    update: 10000,
    retries: { retries: 600, minTimeout: 25, maxTimeout: 500, factor: 1.4, randomize: true },
  })
  try {
    return await action()
  } finally {
    await release()
  }
}
const workers = new Map<string, Promise<void>>()

export function queue(s: Settings) {
  const jobs = join(s.privateDir, 'pending')
  const runFile = (id: string) => join(s.privateDir, 'runs', id + '.json')
  const readRun = async (id: string) => {
    requireValue(uuid.test(id), 'invalid_run_id')
    const run = await readJson<Run>(runFile(id))
    if (run === undefined) return
    requireValue(run.runId === id, 'invalid_run')
    return schema<Run>('run', run, 'run.json')
  }
  const writeRun = (run: Run) => saveJson(runFile(run.runId), schema('run', run, 'run.json'))
  function checkSource(id?: string) {
    requireValue(id === undefined || s.sources.some((src) => src.sourceId === id), 'unknown_source')
  }
  async function drain() {
    await locked(s, 'publish', async () => {
      for (;;) {
        const names = (
          await readdir(jobs).catch((e) => {
            if (missing(e)) return []
            throw e
          })
        )
          .filter((n) => ordinal.test(n))
          .sort()
        if (!names.length) return
        for (const name of names) {
          const file = join(jobs, name)
          const job = await readJson<Job>(file)
          requireValue(job && name.endsWith(job.runId), 'invalid_job')
          const run = await readRun(job.runId)
          requireValue(run, 'missing_run')
          if (run.state === 'queued' || run.state === 'running') {
            run.state = 'running'
            await writeRun(run)
            let result: Run
            try {
              result = await perform(s, job, run)
            } catch (error) {
              result = { ...run, state: 'failed', issues: [issue(error)] }
            }
            await writeRun(result)
          }
          await unlink(file)
        }
      }
    })
  }

  function wake() {
    const active = workers.get(s.privateDir)
    if (active) return active
    const operation = drain().finally(() => {
      workers.delete(s.privateDir)
    })
    workers.set(s.privateDir, operation)
    return operation
  }
  function schedule() {
    // Also check after a running worker's last directory read, so an arriving job cannot be lost.
    const active = workers.get(s.privateDir)
    const work = active ? active.then(wake) : wake()
    void work.catch(() => console.error('Market queue unavailable. Pending jobs remain on disk.'))
  }

  async function submit(input: Request, rollback?: string) {
    checkSource(input.sourceId)
    requireValue(
      ['check', 'publish'].includes(input.mode) &&
        typeof input.idempotencyKey === 'string' &&
        /^[!-~]{1,512}$/.test(input.idempotencyKey),
      'invalid_request',
    )
    if (rollback !== undefined) requireValue(digestPattern.test(rollback), 'invalid_revision')
    const { mode, sourceId, idempotencyKey } = input
    const fingerprint = hashJson([mode, sourceId ?? null, rollback ?? null])
    const path = join(s.privateDir, 'keys', sha256(idempotencyKey) + '.json')
    const runId = await locked(s, 'queue', async () => {
      const receipt = await readJson<Receipt>(path)
      if (receipt && receipt.fingerprint !== fingerprint) throw new MarketError('conflict')
      let allocation = receipt
      if (!allocation) {
        const serial = join(s.privateDir, 'counter.json')
        const n = ((await readJson<number>(serial)) ?? 0) + 1
        requireValue(Number.isSafeInteger(n), 'invalid_sequence')
        await saveJson(serial, n)
        const runId = randomUUID()
        allocation = { fingerprint, runId, order: String(n).padStart(16, '0') + '-' + runId }
        await saveJson(path, allocation, true)
      }
      const { runId, order } = allocation
      requireValue(ordinal.test(order) && order.endsWith(runId), 'invalid_job')
      const old = await readRun(runId)
      if (old && old.state !== 'queued') return runId
      if (!old)
        await writeRun({
          runId,
          state: 'queued',
          ...(sourceId && { sourceId }),
          counts: counts(),
          issues: [],
        })
      const job: Job = { runId, mode, ...(sourceId && { sourceId }), ...(rollback && { rollback }) }
      const index = join(s.privateDir, 'order', order)
      if (!(await readJson(index))) await saveJson(index, { sourceId: sourceId ?? null }, true)
      const pending = join(jobs, order)
      if (!(await readJson(pending))) await saveJson(pending, job, true)
      return runId
    })
    schedule()
    return { runId }
  }
  async function getRun(id: string) {
    const run = await readRun(id)
    if (run?.state === 'queued' || run?.state === 'running') schedule()
    return run
  }
  async function waitForRun(id: string) {
    for (;;) {
      const run = await readRun(id)
      requireValue(run, 'unknown_run')
      if (run.state !== 'queued' && run.state !== 'running') return run
      await wake()
    }
  }
  async function listRuns({ sourceId, cursor, limit = 30 }: ListOptions = {}): Promise<RunPage> {
    checkSource(sourceId)
    requireValue(Number.isInteger(limit) && limit >= 1 && limit <= 100, 'invalid_limit')
    let before = ''
    if (cursor !== undefined) {
      const token = Buffer.from(cursor, 'base64url').toString()
      const prefix = (sourceId ?? '') + ':'
      requireValue(
        token.startsWith(prefix) &&
          ordinal.test(token.slice(prefix.length)) &&
          Buffer.from(token).toString('base64url') === cursor,
        'invalid_cursor',
      )
      before = token.slice(prefix.length)
    }
    const dir = join(s.privateDir, 'order')
    const names = (
      await readdir(dir).catch((e) => {
        if (missing(e)) return []
        throw e
      })
    )
      .filter((k) => ordinal.test(k) && (!before || k < before))
      .sort()
      .reverse()
    const items: Run[] = []
    let last = ''
    for (const name of names) {
      if (
        sourceId &&
        (await readJson<{ sourceId: string }>(join(dir, name)))?.sourceId !== sourceId
      )
        continue
      if (items.length >= limit)
        return {
          items,
          nextCursor: Buffer.from((sourceId ?? '') + ':' + last).toString('base64url'),
        }
      const run = await getRun(name.slice(17))
      requireValue(run, 'missing_run')
      items.push(run)
      last = name
    }
    return { items, nextCursor: null }
  }
  return {
    enqueueSync: (input: Request) => submit(input),
    getRun,
    listRuns,
    waitForRun,
    enqueueRollback: (revision: string, idempotencyKey: string) =>
      submit({ mode: 'publish', idempotencyKey }, revision),
    idle: async () => {
      await wake()
    },
  }
}
