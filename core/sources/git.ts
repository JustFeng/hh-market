import { execFile } from 'node:child_process'
import { devNull } from 'node:os'
import { dirname, parse } from 'node:path'
import { promisify } from 'node:util'
import { MarketError, requireValue } from '../model.ts'
import { commitPattern, filePattern, utf8 } from '../verify/inputs.ts'
import type { SourceTree } from './tree.ts'

const exec = promisify(execFile)
const env = {
  PATH: process.env.PATH,
  LC_ALL: 'C',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_NO_LAZY_FETCH: '1',
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: '',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_LITERAL_PATHSPECS: '1',
}

async function git(repo: string, args: string[], max = 1024 * 1024) {
  try {
    const { stdout } = await exec(
      'git',
      ['--no-pager', '-c', 'core.hooksPath=' + devNull, '-c', 'core.fsmonitor=false', ...args],
      {
        cwd: repo,
        env: { ...env, GIT_CEILING_DIRECTORIES: dirname(repo) },
        encoding: 'buffer',
        timeout: 20000,
        maxBuffer: max,
      },
    )
    return stdout
  } catch {
    throw new MarketError('source_unavailable', 'source.json')
  }
}

// Ask for exact refs only. Run outside a checkout, with no credential helpers,
// URL rewrites, redirect following or interactive authentication.
export async function githubRefs(repo: string, refs: string[]) {
  const names = refs.flatMap((ref) => ref.startsWith('refs/tags/') ? [ref, ref + '^{}'] : [ref])
  const result = new Map<string, string>()
  if (!names.length) return result
  try {
    const { stdout } = await exec('git', [
      '-c', 'http.followRedirects=false', '-c', 'credential.helper=',
      'ls-remote', 'https://github.com/' + repo + '.git', ...names,
    ], {
      cwd: parse(process.cwd()).root,
      env: { ...env, GIT_ALLOW_PROTOCOL: 'https' },
      timeout: 20000,
      maxBuffer: 1024 * 1024,
    })
    for (const line of stdout.trim().split('\n')) {
      const [oid, name] = line.split('\t')
      if (oid && name && commitPattern.test(oid) && names.includes(name)) result.set(name, oid)
    }
    for (const ref of refs) {
      const peeled = result.get(ref + '^{}')
      if (peeled) result.set(ref, peeled)
    }
    return result
  } catch {
    throw new MarketError('source_unavailable', 'source.json')
  }
}

export async function resolveRef(repo: string, ref: string) {
  requireValue(
    commitPattern.test(ref) ||
      (/^refs\/(?:heads|tags|remotes\/origin)\/[A-Za-z0-9_./-]+$/.test(ref) && !ref.includes('..')),
    'invalid_ref',
    'source.json',
  )
  const result = (await git(repo, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']))
    .toString()
    .trim()
  requireValue(commitPattern.test(result), 'invalid_ref', 'source.json')
  return result
}

export async function headCommit(repo: string) {
  const id = (await git(repo, ['rev-parse', '--verify', 'HEAD^{commit}'])).toString().trim()
  requireValue(commitPattern.test(id), 'invalid_commit')
  return id
}

export async function branchHead(repo: string, ref: string) {
  try {
    return await resolveRef(repo, ref)
  } catch (error) {
    if (!ref.startsWith('refs/heads/')) throw error
    // A fresh clone has remote-tracking refs for non-default branches.
    const local = await git(repo, ['for-each-ref', '--format=%(refname)', ref])
    if (local.length) throw error
    return resolveRef(repo, ref.replace('refs/heads/', 'refs/remotes/origin/'))
  }
}

type Blob = { mode: string; oid: string; size: number }
export class GitTree implements SourceTree {
  readonly repo: string
  readonly commit: string
  readonly files: Map<string, Blob>
  private readonly directory: string
  private constructor(repo: string, commit: string, files: Map<string, Blob>, directory: string) {
    this.directory = directory
    this.repo = repo
    this.commit = commit
    this.files = files
  }

  static async open(repo: string, commit: string, roots: string[], directory = '') {
    const prefix = directory ? directory + '/' : ''
    requireValue(
      commitPattern.test(commit) && roots.every((p) => filePattern.test(prefix + p)),
      'invalid_path',
    )
    const tree = await git(repo, ['ls-tree', '-rlz', commit, '--', ...roots.map(root => prefix + root)], 8 * 1024 * 1024)
    const files = new Map<string, Blob>()
    for (const row of tree.toString('utf8').split('\0')) {
      if (!row) continue
      const tab = row.indexOf('\t'),
        path = row.slice(tab + 1 + prefix.length)
      const [mode, type, oid, size] = row.slice(0, tab).split(/\s+/)
      requireValue(
        row.slice(tab + 1).startsWith(prefix) &&
          mode && oid && commitPattern.test(oid) && !files.has(path) && !path.includes('\uFFFD'),
        'invalid_tree',
      )
      files.set(path, { mode: type === 'blob' ? mode : 'forbidden', oid, size: Number(size) })
    }
    return new GitTree(repo, commit, files, directory)
  }

  paths(prefix: string) {
    return [...this.files.keys()]
      .filter((path) => path.startsWith(prefix + '/'))
      .map((path) => path.slice(prefix.length + 1))
  }

  size(path: string, allowExecutable = false) {
    const blob = this.files.get(path)
    requireValue(blob, 'missing_file', path)
    requireValue(
      filePattern.test(path) &&
        (blob.mode === '100644' || (allowExecutable && blob.mode === '100755')) &&
        Number.isSafeInteger(blob.size),
      'invalid_file',
      path,
    )
    return blob.size
  }

  async read(path: string, max = 65536, allowExecutable = false) {
    const size = this.size(path, allowExecutable)
    requireValue(size > 0 && size <= max, 'file_size', path)
    const bytes = await git(
      this.repo,
      ['cat-file', 'blob', this.files.get(path)!.oid],
      Math.max(65536, size + 1),
    )
    requireValue(bytes.length === size, 'source_unavailable', path)
    return bytes
  }

  async changedAt(path: string) {
    const result = await git(this.repo, [
      'log',
      '--no-show-signature',
      '-1',
      '--format=%ct',
      this.commit,
      '--',
      this.directory ? this.directory + '/' + path : path,
    ])
    const time = Number(utf8(result, 'source.json').trim())
    requireValue(Number.isSafeInteger(time) && time > 0, 'invalid_timestamp')
    return new Date(time * 1000).toISOString()
  }
  async codeAt(slug: string, tag: string, codeCommit: string) {
    requireValue(
      (await resolveRef(this.repo, 'refs/tags/' + tag)) === codeCommit &&
        (await this.descendsFrom(codeCommit)),
      'tag_mismatch',
    )
    const roots = ['packages/' + slug]
    const code = await GitTree.open(this.repo, codeCommit, roots, this.directory)
    // The original reviewed tag predates the move into plugins/.
    return this.directory && !code.files.size ? GitTree.open(this.repo, codeCommit, roots) : code
  }

  async descendsFrom(oid: string) {
    if (this.commit === oid) return true
    requireValue(commitPattern.test(oid), 'invalid_commit')
    const base = (await git(this.repo, ['merge-base', this.commit, oid])).toString().trim()
    return base === oid
  }
}
