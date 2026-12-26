import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sha256 } from '../auth/config.ts'
import { ApiError, requireInput } from './errors.ts'
import { valid, type Item, type Override, type OverrideInput } from './contracts.ts'

const ref = 'refs/heads/governance'
const pathFor = (id: string) => `overrides/${id}.json`

function git(repo: string, args: string[], input = '', index?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-c', 'core.hooksPath=/dev/null', '-C', repo, ...args], {
      timeout: 10_000,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'Market Admin',
        GIT_AUTHOR_EMAIL: 'market-admin',
        GIT_COMMITTER_NAME: 'Market Admin',
        GIT_COMMITTER_EMAIL: 'market-admin',
        GIT_INDEX_FILE: index,
      },
    }, (error, stdout) => error ? reject(new ApiError(503)) : resolve(stdout.trimEnd()))
    child.stdin!.on('error', () => reject(new ApiError(503)))
    child.stdin!.end(input)
  })
}

function project(item: Item, record?: Override) {
  const { id, version, lastRunId, review = 'unknown' } = item
  const { pin, visibility } = record ?? item
  const etag = '"' + sha256(JSON.stringify([id, version, record ?? null, pin, visibility])) + '"'
  const result = { id, version, lastRunId, review, pin, visibility, etag }
  if (!valid.item(result)) throw new ApiError(503)
  return result
}

// Git is authoritative. Use an isolated index and update only the dedicated local ref.
export function governance(repo: string, clock: () => number) {
  const head = () => git(repo, ['rev-parse', '--verify', ref + '^{commit}'])

  async function records(commit: string, items: Item[]) {
    if (items.length === 0) return []
    for (const item of items) if (!valid.id(item.id)) throw new ApiError(503)
    const paths = items.map(item => commit + ':' + pathFor(item.id))
    const lines = (await git(repo, ['cat-file', '--batch'], paths.join('\n') + '\n')).split('\n')
    const result: (Override | undefined)[] = []
    for (const [i, path] of paths.entries()) {
      const header = lines.shift()
      if (header === path + ' missing') {
        result.push(undefined)
        continue
      }
      const size = /^[a-f0-9]{40} blob (\d+)$/.exec(header ?? '')?.[1]
      if (!size || Number(size) > 8192) throw new ApiError(503)
      let bytes = lines.shift() ?? ''
      while (Buffer.byteLength(bytes) < Number(size) && lines.length) bytes += '\n' + lines.shift()
      const record = JSON.parse(bytes)
      if (!valid.record(record) || record.id !== items[i]!.id) throw new ApiError(503)
      result.push(record)
    }
    return result
  }

  async function page(items: Item[]) {
    const commit = await head()
    const overrides = await records(commit, items)
    return { commit, items: items.map((item, i) => project(item, overrides[i])) }
  }

  async function change(item: Item, input: OverrideInput, ifMatch: string, key: string, authorize: () => void) {
    requireInput(valid.id(item.id) && valid.override(input))
    const path = pathFor(item.id)
    const operation = sha256(key)
    const fingerprint = sha256(JSON.stringify([item.id, ifMatch, input.visibility, input.pin, input.reason]))
    const previous = await head()
    const prior = await git(repo, ['log', '-1', '--format=%H %s', '--fixed-strings',
      '--grep=Market override ' + operation + ' ', previous])
    if (prior) {
      if (!prior.endsWith(' ' + fingerprint)) throw new ApiError(409)
      const commit = prior.slice(0, 40)
      const [record] = await records(commit, [item])
      return { commit, etag: project(item, record).etag }
    }
    const [before] = await records(previous, [item])
    if (project(item, before).etag !== ifMatch) throw new ApiError(409)
    const time = Math.max(clock(), before ? Date.parse(before.updatedAt) + 1 : 0)
    const record = { id: item.id, ...input, updatedAt: new Date(time).toISOString() }
    if (!valid.record(record)) throw new ApiError(400)
    const dir = await mkdtemp(join(tmpdir(), 'market-index-'))
    try {
      const index = join(dir, 'index')
      await git(repo, ['read-tree', previous], '', index)
      const blob = await git(repo, ['hash-object', '-w', '--stdin'], JSON.stringify(record, null, 2) + '\n')
      await git(repo, ['update-index', '--add', '--cacheinfo', '100644', blob, path], '', index)
      const tree = await git(repo, ['write-tree'], '', index)
      const commit = await git(repo, ['commit-tree', tree, '-p', previous, '-m',
        `Market override ${operation} ${fingerprint}`])
      authorize()
      try {
        await git(repo, ['update-ref', ref, commit, previous])
      } catch (error) {
        if (await head() !== previous) throw new ApiError(409)
        throw error
      }
      return { commit, etag: project(item, record).etag }
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  }
  return { page, change }
}
