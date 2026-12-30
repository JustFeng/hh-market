import { type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { devNull, tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createSyncEngine, type Pointer, type SyncEngine, type Options } from '../index.ts'
import { settings } from '../config.ts'

// Preserve the tagged v1 catalog for the package, governance and migration regressions.
export const sampleConfig = join(import.meta.dirname, 'catalog-sources.json')
export const sample = settings({ offline: true, sources: JSON.parse(readFileSync(sampleConfig, 'utf8')) })
export const ideas = sample.sources.find((s) => s.kind === 'idea')!
export const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
export const pointer = (engine: SyncEngine): Pointer =>
  read(join(engine.config.registry, 'current.json'))
export const put = (path: string, value: unknown) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    typeof value === 'string' || Buffer.isBuffer(value)
      ? value
      : JSON.stringify(value, null, 2) + '\n',
  )
}
export function git(path: string, ...args: string[]) {
  return execFileSync(
    'git',
    ['-c', 'core.hooksPath=' + devNull, '-c', 'core.fsmonitor=false', ...args],
    {
      cwd: path,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Market Test',
        GIT_AUTHOR_EMAIL: 'fixture',
        GIT_COMMITTER_NAME: 'Market Test',
        GIT_COMMITTER_EMAIL: 'fixture',
      },
    },
  ).trim()
}

export function commit(repo: string) {
  git(repo, 'add', '--all')
  git(repo, 'commit', '-q', '-m', 'Update a local test input')
  return git(repo, 'rev-parse', 'HEAD')
}

export function sandbox(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'market-test-'))
  const home = join(root, 'state')
  const governanceRepo = join(root, 'controls')
  mkdirSync(governanceRepo)
  git(governanceRepo, 'init', '-q', '-b', 'governance')
  put(join(governanceRepo, 'overrides/.gitkeep'), '')
  commit(governanceRepo)
  const paths: Record<string, string> = {}
  function source(id: string, as = id) {
    const repo = join(root, as)
    git(root, 'clone', '--quiet', '--no-hardlinks', '--branch', 'main', sample.paths[id]!, repo)
    paths[as] = repo
    return repo
  }
  function engine(options: Options = {}) {
    const core = createSyncEngine({ home, governanceRepo, offline: true, sources: sample.sources, sourcePaths: paths, ...options })
    return core
  }
  function override(id: string, visibility: string, pin: number | null = null) {
    put(join(governanceRepo, 'overrides', id + '.json'), {
      id,
      visibility,
      pin,
      reason: 'Review sample',
      updatedAt: new Date().toISOString(),
    })
    return commit(governanceRepo)
  }
  t.after(() => rmSync(root, { force: true, recursive: true }))
  return { root, home, governanceRepo, paths, source, engine, override }
}

export async function sync(
  e: SyncEngine,
  mode: 'check' | 'publish' = 'publish',
  sourceId?: string,
) {
  const ticket = await e.enqueueSync({
    mode,
    ...(sourceId && { sourceId }),
    idempotencyKey: randomUUID(),
  })
  const run = await e.waitForRun(ticket.runId)
  await e.idle()
  return run
}
