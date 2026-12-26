import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto'
import { join } from 'node:path'
import { canonicalize } from 'json-canonicalize'
import { atomic, optional } from '../files.ts'
import { requireValue, type Pointer, type Settings } from '../model.ts'
import { schema, sha256 } from '../verify/inputs.ts'
import { policy } from '../config.ts'

export type Trust = { keyId: string; registryId: string; publicKey: KeyObject }
export const publicKeyPath = (s: Settings) => join(s.home, 'keys', 'registry.pub')
const keyPath = (s: Settings) => join(s.home, 'keys', 'signing.pem')

export async function readTrust(settings: Settings): Promise<Trust> {
  const bytes = await optional(publicKeyPath(settings))
  requireValue(bytes, 'missing_public_key')
  const publicKey = createPublicKey(bytes)
  requireValue(publicKey.asymmetricKeyType === 'ed25519', 'invalid_key')
  return { registryId: policy.registryId, keyId: 'demo-' + sha256(bytes).slice(0, 20), publicKey }
}

// Call only while holding the publisher lock. Never replace a trust root on restart.
export async function provision(settings: Settings) {
  let secret = await optional(keyPath(settings))
  if (!secret) {
    requireValue(
      !(await optional(publicKeyPath(settings))) &&
        !(await optional(join(settings.registry, 'current.json'))),
      'missing_signing_key',
    )
    secret = Buffer.from(
      generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }),
    )
    await atomic(keyPath(settings), secret, true)
  }
  const signer = createPrivateKey(secret)
  const pub = Buffer.from(createPublicKey(signer).export({ type: 'spki', format: 'pem' }))
  if (!(await optional(publicKeyPath(settings)))) await atomic(publicKeyPath(settings), pub, true)
  const trust = await readTrust(settings)
  requireValue(trust.publicKey.equals(createPublicKey(signer)), 'wrong_key')
  return { trust, signer }
}

export function verifyPointer(
  pointer: Pointer,
  trust: Trust,
  minimum = 0,
  now = Date.now(),
  allowExpired = false,
) {
  schema('current', pointer, 'current.json')
  const { signature, ...payload } = pointer
  requireValue(
    payload.registryId === trust.registryId && payload.keyId === trust.keyId,
    'untrusted_registry',
  )
  requireValue(
    verify(
      null,
      Buffer.from(canonicalize(payload)),
      trust.publicKey,
      Buffer.from(signature, 'base64'),
    ),
    'invalid_signature',
  )
  const start = Date.parse(pointer.issuedAt),
    end = Date.parse(pointer.expiresAt)
  requireValue(
    start <= now && start < end && end - start <= policy.validitySeconds * 1000,
    'invalid_time',
  )
  requireValue(allowExpired || end > now, 'expired')
  requireValue(pointer.sequence >= minimum, 'rollback')
}

export function issuePointer(
  revision: string,
  manifestSha256: string,
  sequence: number,
  trust: Trust,
  signer: KeyObject,
): Pointer {
  const now = Date.now()
  const payload = {
    schemaVersion: 1 as const,
    registryId: trust.registryId,
    revision,
    sequence,
    manifestSha256,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 1000 * policy.validitySeconds).toISOString(),
    keyId: trust.keyId,
  }
  const signature = sign(null, Buffer.from(canonicalize(payload)), signer).toString('base64')
  return { ...payload, signature }
}
