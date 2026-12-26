import { sha256 } from '../auth/config.ts'
import { ApiError } from './errors.ts'

type Result = { runId: string; etag?: string; commit?: string }

// Coalesce concurrent requests. The queue and Git retain their own operation identities on restart.
export function operations() {
  const recent = new Map<string, { fingerprint: string; result: Promise<Result>; pending: boolean }>()
  return async (key: string, args: unknown[], execute: () => Promise<Result>) => {
    const id = sha256(key)
    const fingerprint = sha256(JSON.stringify(args))
    const known = recent.get(id)
    if (known) {
      if (known.fingerprint !== fingerprint) throw new ApiError(409)
      return known.result
    }
    if (recent.size >= 1024) {
      const oldest = [...recent].find(([, entry]) => !entry.pending)
      if (!oldest) throw new ApiError(503)
      recent.delete(oldest[0])
    }
    const entry = { fingerprint, result: execute(), pending: true }
    recent.set(id, entry)
    try {
      return await entry.result
    } catch (error) {
      recent.delete(id)
      throw error
    } finally {
      entry.pending = false
    }
  }
}
