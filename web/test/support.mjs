import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { inputs } from '../snapshot.mjs'

export const web = resolve(import.meta.dirname, '..')
export const json = path => JSON.parse(readFileSync(resolve(web, '..', path)))
export const defaults = json('config/routes.json')
export const vectors = json('contracts/v1/links.json')
export const fixtures = resolve(web, '../contracts/v1/fixtures')

export function temporary(test) {
  const base = join(web, '.runtime')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'portal-'))
  test.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

export function snapshot(dir, pointer) {
  const trust = inputs({})
  const root = join(dir, 'registry')
  cpSync(trust.root, root, { recursive: true })
  if (pointer) copyFileSync(join(fixtures, 'pointers', pointer + '.json'), join(root, 'current.json'))
  return { ...trust, root }
}
