import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { GitTree, headCommit } from '../../core/sources/git.ts'
import { commitPattern, parseJson } from '../../core/verify/inputs.ts'
import { MarketError, requireValue } from '../../core/model.ts'

export type Client = { launcher: string; commit: string }

export async function configuredClient(): Promise<Client | undefined> {
  const path = process.env.HH_MARKET_CONFIG
  if (!path) return
  const { client } = parseJson<{ client?: Client }>(await readFile(path), 'config.json')
  if (!client) return
  const entry = 'apps/desktop/market/demo.mjs'
  const { launcher, commit } = client
  requireValue(
    typeof launcher === 'string' && isAbsolute(launcher) && commitPattern.test(commit),
    'invalid_client',
  )
  const root = resolve(dirname(launcher), '../../..')
  requireValue(resolve(root, entry) === launcher, 'invalid_client')
  requireValue((await headCommit(root)) === commit, 'client_changed')
  const tree = await GitTree.open(root, commit, [entry])
  requireValue(
    (await tree.read(entry, 1024 * 1024, true)).equals(await readFile(launcher)),
    'client_changed',
  )
  return { launcher, commit }
}

export async function launchClient(client: Client, trust: string, certificate: string) {
  const root = resolve(dirname(client.launcher), '../../..')
  const child = spawn(process.execPath, [client.launcher, 'start', trust], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      SystemRoot: process.env.SystemRoot,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      TEMP: process.env.TEMP,
      TMPDIR: process.env.TMPDIR,
      NODE_EXTRA_CA_CERTS: certificate,
      HH_MARKET_DATA_DIR: dirname(trust),
      HH_MARKET_CONFIG: trust,
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const output = createInterface({ input: child.stdout })
  const exited = once(child, 'exit')
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    if (
      (await Promise.race([exited.then(() => true), delay(10000, false, { ref: false })])) === false
    )
      child.kill('SIGKILL')
    await exited
  }
  async function ready() {
    for await (const line of output) {
      if (!line.startsWith('{') || line.length > 8192) continue
      const value = JSON.parse(line)
      if (value.healthy === true && value.registered === true) return true
    }
    return false
  }
  try {
    const healthy = await Promise.race([
      ready(),
      exited.then(() => false),
      delay(60000, false, { ref: false }),
    ])
    requireValue(healthy, 'client_unavailable')
    return {
      status: () => ({
        commit: client.commit,
        running: child.exitCode === null && child.signalCode === null,
      }),
      stop,
    }
  } catch {
    await stop().catch(() => undefined)
    throw new MarketError('client_unavailable')
  } finally {
    output.close()
    child.stdout.resume()
  }
}
