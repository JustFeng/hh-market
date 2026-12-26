import { join } from 'node:path'
import { environmentOptions, settings } from './config.ts'
import { type Options, type Request, type ListOptions } from './model.ts'
import { optional } from './files.ts'
import { queue, locked } from './queue.ts'
import { activeState } from './index/publish.ts'
import { provision, publicKeyPath } from './index/trust.ts'
import { sha256 } from './verify/inputs.ts'

export type {
  Run,
  Request,
  ListOptions,
  RunPage,
  Options,
  Source,
  Item,
  Pointer,
  Override,
} from './model.ts'
export { MarketError } from './model.ts'
export { verifyPointer, readTrust } from './index/trust.ts'
export { readSnapshot } from './index/snapshot.ts'

export function createSyncEngine(options: Options = environmentOptions()) {
  const config = settings(options)
  let cache: Awaited<ReturnType<typeof activeState>> | undefined
  const read = async () => {
    const bytes = await optional(join(config.registry, 'current.json'))
    if (!cache || !bytes || sha256(bytes) !== cache.rawHash) cache = await activeState(config)
    return cache
  }
  const catalog = {
    async items() {
      return structuredClone((await read()).inventory)
    },
    async isPublished(id: string, version: string) {
      const state = await read()
      const pointer = state.pointer
      const record = state.snapshot.records.get(id)
      return Boolean(
        pointer &&
          Date.parse(pointer.expiresAt) > Date.now() &&
          record?.availability === 'ready' &&
          record.item.version === version,
      )
    },
    async active() {
      const { pointer, governanceCommit } = await read()
      return pointer && governanceCommit
        ? { revision: pointer.revision, governanceCommit, expiresAt: pointer.expiresAt }
        : null
    },
  }
  return {
    ...queue(config),
    config,
    catalog,
    async prepare() {
      return locked(config, 'publish', async () => {
        const { trust } = await provision(config)
        return {
          registryId: trust.registryId,
          keyId: trust.keyId,
          publicKey: publicKeyPath(config),
          root: config.registry,
        }
      })
    },
    async history() {
      return (await activeState(config)).history
    },
  }
}
export type SyncEngine = ReturnType<typeof createSyncEngine>
let shared: SyncEngine | undefined
const instance = () => (shared ??= createSyncEngine())
export const enqueueSync = (input: Request) => instance().enqueueSync(input)
export const getRun = (runId: string) => instance().getRun(runId)
export const listRuns = (filter: ListOptions = {}) => instance().listRuns(filter)
