import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import SwaggerParser from '@apidevtools/swagger-parser'
import {
  ajv,
  checked,
  contracts,
  fixtures,
  read,
  root,
  validate,
  type Document,
} from './contracts/files.ts'
import { checkVectors } from './contracts/vectors.ts'
import { checkCatalog, checkStats } from './contracts/http.ts'

for (const spec of ['admin', 'bridge']) {
  const file = spec + '.openapi.json'
  const path = resolve(contracts, file)
  await SwaggerParser.validate(path, { resolve: { http: false } })
  const schemas = read(path).components.schemas
  // Point local OpenAPI component references at equivalent JSON Schema definitions.
  const defs = JSON.parse(JSON.stringify(schemas).replaceAll('#/components/schemas/', '#/$defs/'))
  ajv.addSchema({ $id: file, $defs: defs }, file)
  for (const name of Object.keys(schemas)) assert(ajv.getSchema(file + '#/$defs/' + name), name)
}

function matches(name: string, data: unknown) {
  const [api, type] = name.split('.')
  const validator = ajv.getSchema(api + '.openapi.json#/$defs/' + type)
  assert(validator, name)
  const result = validator(data)
  assert(typeof result === 'boolean', 'Contract validators must run synchronously')
  return result
}

const sources = read(resolve(root, 'config/sources.json'))
const routes = read(resolve(root, 'config/routes.json'))
const policy = read(resolve(root, 'config/policy.json'))
assert(Array.isArray(sources))
assert.equal(new Set(sources.map((s) => s.sourceId)).size, sources.length)
for (const config of sources) {
  validate('source-entry#/$defs/SourceConfig', config)
  validate('source-entry#/$defs/SourceConfig', { ...config, root: '../other' }, false)
  assert(routes.enabledMarkets.includes(config.kind))
  assert(routes.routes[config.kind].base.startsWith('/market/'))
}
const assets = resolve(root, 'web/assets')
const list = read(resolve(assets, 'sources.json'))
assert.equal(list.commit, policy.baseline)
for (const name of Object.keys(list.files)) checked(assets, name, list.files[name].sha256)

const run = read(resolve(fixtures, 'run.json'))
const override = read(resolve(fixtures, 'override.json'))
const admin = read(resolve(fixtures, 'admin.json'))
validate('run', run)
validate('run', { ...run, state: 'complete' }, false)
validate('override', override)
validate('override', { ...override, pin: 0 }, false)
assert(matches('admin.Run', run))
assert(matches('admin.Error', admin.error))
for (const record of admin.items.items) assert(matches('admin.ManagedItem', record))
assert(matches('admin.SyncInput', { mode: 'check' }))
assert(!matches('admin.SyncInput', { mode: 'publish', url: 'other' }))

const { entries, revision } = checkVectors()
checkCatalog(matches)
checkStats(matches)
const links = read(resolve(contracts, 'links.json'))
assert.equal(links.scheme, 'hiharness')
assert.equal(links.host, 'market')
assert.equal(links.path, '/open')
assert(links.accepted.some(({ ref }: Document) => ref.kind === 'pet'))
const prefix = links.scheme + '://' + links.host + links.path + '?'
function parseLink(url: string): Document | string {
  if (Buffer.byteLength(url) > links.maxBytes || !url.startsWith(prefix) || /[#\s]/.test(url)) {
    return 'invalid_ref'
  }
  const fields: Document = Object.create(null)
  for (const pair of url.slice(prefix.length).split('&')) {
    const parts = pair.split('=')
    if (parts.length !== 2) return 'invalid_ref'
    try {
      const name = decodeURIComponent(parts[0]!)
      if (!links.keys.includes(name) || Object.hasOwn(fields, name)) return 'invalid_ref'
      fields[name] = decodeURIComponent(parts[1]!)
    } catch {
      return 'invalid_ref'
    }
  }
  if (fields.v !== '1') return 'invalid_ref'
  const ref = { ...fields, v: 1 }
  if (!matches('bridge.MarketRef', ref)) return 'invalid_ref'
  if (fields.registry !== policy.registryId) return 'untrusted_registry'
  const match = entries.get([fields.kind, fields.source, fields.slug].join('/'))
  if (!match) return 'not_found'
  return fields.version === match.item.version ? ref : 'version_mismatch'
}

for (const { url, ref } of links.accepted) {
  assert.deepEqual(parseLink(url), ref)
  const { item, detailSha256 } = entries.get([ref.kind, ref.source, ref.slug].join('/'))!
  assert(matches('bridge.Resolved', { revision, item, detailSha256 }))
  const input = { ref, revision, detailSha256 }
  assert.equal(matches('bridge.ArchiveInput', input), ['pet', 'theme'].includes(ref.kind))
  assert.equal(
    matches('bridge.PluginInput', { ...input, installationId: null }),
    ref.kind === 'plugin',
  )
  assert(!matches('bridge.PluginInput', { ...input, installationId: null, spec: 'other' }))
  for (const tag of item.tags) assert(policy.tags.includes(tag))
}
for (const { name, url, code } of links.rejected) assert.equal(parseLink(url), code, name)
const entry = read(resolve(fixtures, 'sources/ideas/weekly-report/market.json'))
validate('source-entry', { ...entry, copy: { en: entry.copy.en } }, false)
validate(
  'source-entry',
  { ...entry, target: { ...entry.target, activationId: 'unexpected' } },
  false,
)
validate('source-entry', { ...entry, kind: 'plugin' }, false)
const pet = entries.get('pet/pets/demo-pet')!.item
validate('market-item', { ...pet, version: 'edition_A' })
validate(
  'market-item',
  { ...pet, data: { ...pet.data, archive: { ...pet.data.archive, path: '../escape.zip' } } },
  false,
)
console.log(
  '8 schemas, 2 OpenAPI documents,',
  links.accepted.length + links.rejected.length,
  'link cases and website checksums passed',
)
