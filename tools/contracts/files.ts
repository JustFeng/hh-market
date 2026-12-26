import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import formats from 'ajv-formats'

export const contracts = resolve(import.meta.dirname, '../../contracts/v1')
export const fixtures = resolve(contracts, 'fixtures')
export const registry = resolve(fixtures, 'registry/v1')
export const root = resolve(contracts, '../..')

// Test files have different wire shapes. Validate each shape before using its fields.
export type Document = Record<string, any>
export function read(path: string): Document {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function sha(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function checked(base: string, path: string, digest: string): Buffer {
  const file = resolve(base, path)
  assert(file.startsWith(base + sep), path)
  const bytes = readFileSync(file)
  assert.equal(sha(bytes), digest, path)
  return bytes
}

export const ajv = new Ajv2020({ strict: true, allErrors: true })
formats.default(ajv)
const schemaNames = [
  'current',
  'manifest',
  'index',
  'market-item',
  'source-entry',
  'stats',
  'override',
  'run',
]
for (const name of schemaNames) {
  const path = name + '.schema.json'
  const schema = read(resolve(contracts, path))
  assert(ajv.validateSchema(schema), path)
  ajv.addSchema(schema, path)
  assert(ajv.getSchema(path), path)
}

export function validate(name: string, record: unknown, expected = true) {
  const [file, anchor] = name.split('#')
  const key = file + '.schema.json' + (anchor ? '#' + anchor : '')
  const validator = ajv.getSchema(key)
  assert(validator, key)
  assert.equal(validator(record), expected, name + ' ' + ajv.errorsText(validator.errors))
}
