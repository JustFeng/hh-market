import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import formats from 'ajv-formats'
import { canonicalize } from 'json-canonicalize'
import { visit } from 'jsonc-parser'
import { MarketError, requireValue } from '../model.ts'

export const project = resolve(import.meta.dirname, '../..')
export const sha256 = (bytes: string | Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')
export const integrity = (bytes: Uint8Array) =>
  'sha512-' + createHash('sha512').update(bytes).digest('base64')
export const hashJson = (data: unknown) => sha256(canonicalize(data))
export const jsonBytes = (data: unknown) =>
  Buffer.from(JSON.stringify(data, null, 2) + '\n', 'utf8')
export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
export const slugPattern = /^[a-z][a-z0-9-]{0,63}$/
export const commitPattern = /^[a-f0-9]{40}$/
export const digestPattern = /^[a-f0-9]{64}$/
export const filePattern =
  /^(?:[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/

export function utf8(bytes: Uint8Array, file: string) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    requireValue(!text.startsWith('\uFEFF') && !text.includes('\0'), 'invalid_utf8', file)
    return text
  } catch {
    throw new MarketError('invalid_utf8', file)
  }
}

// JSON.parse alone would silently discard an earlier duplicate field.
export function parseJson<T>(bytes: Uint8Array, file: string): T {
  const text = utf8(bytes, file)
  const stack: Set<string>[] = []
  let depth = 0
  const descend = () => requireValue(++depth <= 64, 'json_depth', file)
  try {
    visit(
      text,
      {
        onObjectBegin() {
          descend()
          stack.push(new Set())
        },
        onObjectProperty(key) {
          const keys = stack.at(-1)!
          requireValue(!keys.has(key), 'duplicate_key', file)
          requireValue(key !== '__proto__' && !/\p{Cs}/u.test(key), 'invalid_key', file)
          keys.add(key)
        },
        onObjectEnd() {
          stack.pop()
          depth--
        },
        onArrayBegin() {
          descend()
        },
        onArrayEnd() {
          depth--
        },
        onLiteralValue(value) {
          if (typeof value === 'string') requireValue(!/\p{Cs}/u.test(value), 'invalid_utf8', file)
          if (typeof value === 'number')
            requireValue(Number.isFinite(value), 'invalid_number', file)
        },
        onError() {
          throw new MarketError('invalid_json', file)
        },
      },
      { disallowComments: true, allowTrailingComma: false },
    )
    return JSON.parse(text) as T
  } catch (err) {
    throw err instanceof MarketError ? err : new MarketError('invalid_json', file)
  }
}
const ajv = new Ajv2020({ strict: true, ownProperties: true })
formats.default(ajv)
for (const name of [
  'source-entry',
  'market-item',
  'override',
  'run',
  'current',
  'manifest',
  'index',
]) {
  const file = name + '.schema.json'
  ajv.addSchema(JSON.parse(readFileSync(resolve(project, 'contracts/v1', file), 'utf8')), file)
}
export function schema<T>(name: string, data: unknown, file = 'market.json'): T {
  const [base, part] = name.split('#')
  const validator = ajv.getSchema(base + '.schema.json' + (part ? '#/$defs/' + part : ''))
  if (!validator) throw new Error('Missing contract ' + name)
  if (!validator(data)) {
    const path = validator.errors?.[0]?.instancePath ?? ''
    throw new MarketError(
      'invalid_' + base!.replace('-', '_'),
      file,
      /^[/A-Za-z0-9_~-]{0,220}$/.test(path) ? path : '',
    )
  }
  return data as T
}
