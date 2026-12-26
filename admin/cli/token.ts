import { linkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { configDir, fileConfig, privateDir, secret, sha256 } from '../auth/config.ts'

function main() {
  const command = process.argv[2]
  if (process.argv.length !== 3 || (command !== 'init' && command !== 'rotate')) {
    throw Error('Usage: admin:token init | rotate')
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Interactive terminal required.')
  if (process.env.ADMIN_TOKEN_SHA256 !== undefined) {
    throw Error('An environment override is active. Rotate the secret at its source.')
  }

  const dir = privateDir(configDir())
  const target = join(dir, 'admin.json')
  const pending = join(dir, 'admin.pending')
  // A single exclusive staging file serializes competing rotations.
  writeFileSync(pending, '', { flag: 'wx', mode: 0o600 })
  let renamed = false
  try {
    const version = command === 'init' ? 1 : fileConfig(dir).version + 1
    if (!Number.isSafeInteger(version)) throw Error('Invalid version')
    const token = secret()
    writeFileSync(pending, JSON.stringify({ version, sha256: sha256(token) }), { flush: true })
    if (command === 'init') linkSync(pending, target)
    else {
      renameSync(pending, target)
      renamed = true
    }
    process.stdout.write(token + '\n')
  } finally {
    if (!renamed) rmSync(pending, { force: true })
  }
}

try {
  main()
} catch (error) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) console.error('Interactive terminal required.')
  else if (process.env.ADMIN_TOKEN_SHA256 !== undefined) console.error('An environment override is active.')
  else if ((error as NodeJS.ErrnoException).code === 'EEXIST') console.error('Token already initialized or busy.')
  else console.error('Cannot update admin token. Check the command, configuration and permissions.')
  process.exitCode = 1
}
