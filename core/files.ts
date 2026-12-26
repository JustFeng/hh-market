import { mkdir, readFile, rename, writeFile, unlink, link, lstat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { jsonBytes, parseJson } from './verify/inputs.ts'
import { requireValue } from './model.ts'

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}
export async function optional(path: string) {
  try {
    return await readFile(path)
  } catch (error) {
    if (missing(error)) return
    throw error
  }
}
export async function readJson<T>(path: string): Promise<T | undefined> {
  const bytes = await optional(path)
  return bytes ? parseJson<T>(bytes, 'state.json') : undefined
}
export async function atomic(
  path: string,
  bytes: Uint8Array,
  exclusive = false,
  beforeCommit?: () => Promise<void>,
) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true })
    await beforeCommit?.()
    if (exclusive) await link(temp, path)
    else await rename(temp, path)
  } finally {
    await unlink(temp).catch((err) => {
      if (!missing(err)) throw err
    })
  }
}
export const saveJson = (path: string, value: unknown, exclusive = false) =>
  atomic(path, jsonBytes(value), exclusive)
export async function immutable(path: string, bytes: Buffer) {
  try {
    await atomic(path, bytes, true)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const stat = await lstat(path)
  requireValue(
    stat.isFile() && stat.size === bytes.length && (await readFile(path)).equals(bytes),
    'immutable_conflict',
  )
}
