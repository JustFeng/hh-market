import { readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { cursor, parseCursor, query, valid, type StatsEvent } from '../api/contracts.ts'
import { ApiError, requireInput } from '../api/errors.ts'
import { privateDir, sha256 } from '../auth/config.ts'

export function openStats(directory: string, clock: () => number = Date.now) {
  const path = join(privateDir(directory), 'stats.sqlite')
  for (const name of [path, path + '-wal', path + '-shm', path + '-journal']) {
    const file = lstatSync(name, { throwIfNoEntry: false })
    if (file && (!file.isFile() || file.nlink !== 1)) throw Error('Unsafe statistics file')
  }
  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;')
  db.exec(readFileSync(new URL('../../contracts/v1/stats.sqlite.sql', import.meta.url), 'utf8'))
  const add = db.prepare(`
    INSERT INTO market_daily_stats (day, id, version, downloads, installs, updates)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, id, version) DO UPDATE SET
      downloads = downloads + excluded.downloads,
      installs = installs + excluded.installs,
      updates = updates + excluded.updates
  `)

  function record(value: StatsEvent) {
    requireInput(valid.event(value))
    const day = new Date(clock()).toISOString().slice(0, 10)
    add.run(day, value.id, value.version, Number(value.event === 'download'),
      Number(value.event === 'install'), Number(value.event === 'update'))
  }

  function summary(params: URLSearchParams) {
    const q = query(params, ['from', 'to', 'id', 'kind', 'itemId', 'cursor', 'limit'])
    const { from, to, kind } = q
    const id = q.id ?? q.itemId
    requireInput(!(q.id && q.itemId) && (!id || valid.id(id)) && (!from || valid.day(from)) &&
      (!to || valid.day(to)) && (!from || !to || from <= to))
    const filter = sha256(JSON.stringify([id, kind, from, to]))
    const limit = Number(q.limit ?? 30)
    const clauses = ['1']
    const values: string[] = []
    if (from) { clauses.push('day >= ?'); values.push(from) }
    if (to) { clauses.push('day <= ?'); values.push(to) }
    if (id) { clauses.push('id = ?'); values.push(id) }
    if (kind) { clauses.push('id GLOB ?'); values.push(kind + '/*') }
    if (q.cursor) {
      const [, day, lastId, version] = parseCursor(q.cursor, filter, 4)
      requireInput(day && valid.day(day) && lastId && valid.id(lastId) && version)
      clauses.push('(day < ? OR (day = ? AND (id, version) > (?, ?)))')
      values.push(day, day, lastId, version)
    }
    const items = db.prepare(`
      SELECT day, id, version, downloads, installs, updates FROM market_daily_stats
      WHERE ${clauses.join(' AND ')} ORDER BY day DESC, id, version LIMIT ?
    `).all(...values, limit + 1)
    let nextCursor = null
    if (items.length > limit) {
      items.pop()
      const row = items.at(-1)!
      nextCursor = cursor([filter, String(row.day), String(row.id), String(row.version)])
    }
    return { items, nextCursor }
  }
  return { record, summary, close: () => db.close() }
}

// A single window bounds the per-source map by the global request budget.
export function eventLimiter(clock: () => number, perSource = 120, total = 2400) {
  let end = 0
  let used = 0
  const sources = new Map<string, number>()
  return (source: string) => {
    const now = clock()
    if (now >= end) {
      sources.clear()
      used = 0
      end = now + 60_000
    }
    const count = sources.get(source) ?? 0
    if (count >= perSource || used >= total) throw new ApiError(429, Math.ceil((end - now) / 1000))
    sources.set(source, count + 1)
    used++
  }
}
