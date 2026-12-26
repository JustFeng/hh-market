import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'

export const secret = () => randomBytes(32).toString('base64url')
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const digest = /^[a-f0-9]{64}$/

export function configDir() {
  return resolve(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'hh-market')
}

export function privateDir(path: string) {
  const root = realpathSync(resolve(import.meta.dirname, '../..'))
  function check(target: string) {
    if (target === root || target.startsWith(root + sep)) throw Error('Private directory required')
  }
  check(resolve(path))
  mkdirSync(path, { recursive: true, mode: 0o700 })
  check(realpathSync(path))
  const stat = lstatSync(path)
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) {
    throw Error('Invalid private directory')
  }
  if ((stat.mode & 0o777) !== 0o700) chmodSync(path, 0o700)
  return path
}

export function fileConfig(dir: string): { version: number; sha256: string } {
  const path = join(dir, 'admin.json')
  const file = lstatSync(path)
  const parent = lstatSync(dir)
  const uid = process.getuid?.()
  if (!file.isFile() || !parent.isDirectory() || file.size > 512 ||
      (uid !== undefined && [parent, file].some(s => s.uid !== uid || (s.mode & 0o077)))) {
    throw Error('Unsafe token configuration')
  }
  const data = JSON.parse(readFileSync(path, 'utf8'))
  if (!Number.isSafeInteger(data.version) || data.version < 1 ||
      typeof data.sha256 !== 'string' || !digest.test(data.sha256) || Object.keys(data).length !== 2) {
    throw Error('Invalid token configuration')
  }
  return data
}

// Reload on every authorization, including when the service is already running.
export function credentials(dir: string) {
  const injected = process.env.ADMIN_TOKEN_SHA256
  if (injected !== undefined) return digest.test(injected) ? { version: 0, sha256: injected } : null
  try {
    return fileConfig(dir)
  } catch {
    return null
  }
}
