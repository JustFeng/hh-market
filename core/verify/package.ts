import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { gunzipSync } from 'node:zlib'
import { list } from 'tar'
import { parse, type Program } from 'acorn'
import semver from 'semver'
import { type ReleaseLock, type PluginData, requireValue, MarketError } from '../model.ts'
import { digestPattern, filePattern, parseJson, sha256, utf8 } from './inputs.ts'
import { packageMetadata, serverManifest } from './harness/plugin.ts'
import { staticManifest } from './harness/static-entry.ts'

export const maxTgz = 8 * 1024 * 1024

export async function unpack(bytes: Buffer) {
  const files = new Map<string, Buffer>()
  requireValue(bytes.length <= maxTgz, 'archive_too_large')
  const tar = gunzipSync(bytes, { maxOutputLength: 24 * 1024 * 1024 })
  const parser = list({
    strict: true,
    onReadEntry(entry) {
      const name = entry.path.slice('package/'.length)
      if (
        !entry.path.startsWith('package/') ||
        entry.type !== 'File' ||
        !filePattern.test(name) ||
        files.has(name) ||
        entry.size > maxTgz ||
        files.size >= 260
      ) {
        parser.abort(new Error('Invalid npm member'))
        return
      }
      const chunks: Buffer[] = []
      files.set(name, Buffer.alloc(0))
      entry.on('data', (chunk) => chunks.push(chunk))
      entry.on('end', () => files.set(name, Buffer.concat(chunks)))
    },
  })
  await pipeline(Readable.from([tar]), parser)
  return files
}

function code(bytes: Buffer, path: string): Program {
  const program = parse(utf8(bytes, path), {
    ecmaVersion: 'latest',
    sourceType: path.endsWith('.cjs') ? 'script' : 'module',
  })
  // Only bundled demo builds are eligible. No static or computed module loading.
  function inspect(node: unknown, depth: number) {
    requireValue(depth < 256, 'dynamic_module')
    if (!node || typeof node !== 'object') return
    const expr = node as { type?: string; source?: unknown; name?: string }
    requireValue(
      expr.type !== 'ImportExpression' &&
        expr.type !== 'ImportDeclaration' &&
        !(expr.type?.startsWith('Export') && expr.source) &&
        !(expr.type === 'Identifier' && expr.name === 'require'),
      'dynamic_module',
    )
    for (const child of Object.values(node)) inspect(child, depth + 1)
  }
  inspect(program, 0)
  return program
}

function strings(value: unknown) {
  requireValue(
    Array.isArray(value) && value.every((v) => typeof v === 'string' && /^!?[a-z0-9_-]+$/.test(v)),
    'invalid_platform',
  )
  return value as string[]
}

export async function inspectPackage(tgz: Buffer, lock: ReleaseLock) {
  try {
    const files = await unpack(tgz)
    const get = (name: string) => {
      const bytes = files.get(name)
      requireValue(bytes?.length, 'missing_package_file')
      return bytes
    }
    const raw = parseJson<Record<string, any>>(get('package.json'), 'package.json')
    requireValue(
      raw.name === lock.name &&
        raw.version === lock.version &&
        semver.valid(raw.version) === raw.version,
      'version_mismatch',
    )
    for (const key of [
      'scripts',
      'dependencies',
      'peerDependencies',
      'optionalDependencies',
      'bundledDependencies',
      'bundleDependencies',
      'bin',
    ]) {
      requireValue(!(key in raw) || Object.keys(raw[key]).length === 0, 'external_runtime')
    }
    const { hhPlugin: spec } = packageMetadata.parse(raw)
    if (spec.runtimeApi)
      requireValue(
        semver.validRange(spec.runtimeApi) && semver.satisfies('1.1.0', spec.runtimeApi),
        'incompatible_runtime',
      )
    if (raw.engines?.node !== undefined)
      requireValue(
        typeof raw.engines.node === 'string' && semver.validRange(raw.engines.node),
        'invalid_platform',
      )
    const manifest = serverManifest.parse(
      staticManifest(code(get(spec.entry), spec.entry), spec.export, spec.kind),
    )
    requireValue(
      manifest.version === lock.version &&
        manifest.id === lock.pluginId &&
        manifest.kind === spec.kind,
      'manifest_mismatch',
    )
    const capabilities = manifest.capabilities ?? []
    const permissions = spec.permissions ?? []
    requireValue(new Set(capabilities).size === capabilities.length, 'permission_mismatch')
    const grants = new Set(
      permissions.map((p) => (p.startsWith('storage:intercept:') ? 'storage:intercept' : p)),
    )
    if (spec.kind === 'channel') {
      requireValue(
        grants.delete('channel:register') &&
          spec.schemaVersion === undefined &&
          [...grants].every((p) => p === 'http:register' || p === 'secrets:manage'),
        'permission_mismatch',
      )
    }
    requireValue(
      capabilities.every((c) => grants.has(c)) && grants.size === capabilities.length,
      'permission_mismatch',
    )
    const allowed = new Set(['package.json', spec.entry, 'README.md', 'LICENSE'])
    if (spec.ui) {
      for (const item of spec.ui.contributions) {
        if (item.kind === 'slot')
          requireValue(
            spec.kind === 'channel' && item.target === 'connections.detail.' + manifest.id,
            'ui_mismatch',
          )
      }
      for (const file of spec.ui.files) {
        const name = 'ui/' + file.path
        const bytes = get(name)
        requireValue(
          digestPattern.test(file.sha256) && sha256(bytes) === file.sha256,
          'ui_integrity',
        )
        requireValue(/\.(?:js|css|json|png|webp|jpe?g|gif)$/.test(name), 'invalid_ui_file')
        if (name.endsWith('.js')) code(bytes, name)
        if (name.endsWith('.json')) parseJson(bytes, name)
        allowed.add(name)
      }
    }
    for (const name of files.keys()) requireValue(allowed.has(name), 'unexpected_package_file')
    const data: PluginData = {
      name: lock.name,
      pluginId: manifest.id,
      pluginKind: manifest.kind,
      distTag: lock.distTag,
      integrity: lock.integrity,
      permissions,
      capabilities,
      evidence: 'digest-only',
      ...(spec.runtimeApi && { runtimeApi: spec.runtimeApi }),
      ...(raw.os && { os: strings(raw.os) }),
      ...(raw.cpu && { cpu: strings(raw.cpu) }),
      ...(raw.engines?.node && { node: raw.engines.node }),
    }
    return { data, files, raw }
  } catch (error) {
    throw new MarketError(
      error instanceof MarketError ? error.code : 'invalid_package',
      'release.lock.json',
      '',
      true,
    )
  }
}
