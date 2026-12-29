# Market sync engine

The public entry point is [core/index.ts](index.ts). It exports a process-wide adapter and an explicit instance factory. Both use the [v1 contracts](../contracts/v1/README.md).

```ts
import { createSyncEngine, enqueueSync, getRun, listRuns } from './core/index.ts'

const { runId } = await enqueueSync({ mode: 'publish', idempotencyKey: crypto.randomUUID() })
const report = await getRun(runId)
const page = await listRuns({ limit: 30 })
```

`enqueueSync({sourceId?,mode,idempotencyKey})` returns a durable ticket. The same key and request return the original run. Reusing a key with different arguments raises `MarketError` with code `conflict`. The CLI waits for a terminal report. The admin API returns the ticket immediately. A check validates and compiles candidates without writing a public pointer or generating a signing key.

`getRun(runId)` returns a sanitized Run or undefined. `listRuns({sourceId?,cursor?,limit?})` returns `{items,nextCursor}`, newest first, with a default page size of 30 and maximum of 100. Keep the filter unchanged across pages. Each report is stored under `private/runs/` in the selected state directory. Request keys are hashed. Locks separate queue admission, publication and launcher control. The next worker drains persisted pending jobs after a restart.

For a trusted host, use `createSyncEngine(options)` or `createSyncEngine()` with the [deployment environment](../tools/README.md). The returned object also supplies the following operations.

- `waitForRun(runId)` waits for completion. `idle()` drains pending work before shutdown.
- `prepare()` creates a local Ed25519 key pair if necessary. It returns `{registryId,keyId,publicKey,root}` with file paths. The signing key is never returned.
- `history()` lists the ten most recent distinct healthy revisions eligible for rollback. `enqueueRollback(revision,idempotencyKey)` issues a ticket and revalidates current inputs, governance and prior content. A rollback always uses a higher sequence. Revocations remain in force.
- `catalog.items()` returns records for the administration UI, including withdrawn items and rejected records with a usable version. `catalog.isPublished(id,version)` checks the exact active, unexpired, ready version. `catalog.active()` returns `{revision,governanceCommit,expiresAt}` or null.
- `config.registry` identifies the signed static registry root. `readTrust(config)`, `verifyPointer(pointer,trust,minimumSequence)` and `readSnapshot(root,pointer)` verify the signing chain and files. Verify the pointer before consuming a snapshot.

## Source and publication rules

[Approved sources](../config/sources.json) map four stable category IDs to directories of `JustFeng/hh-market-catalog`. A full sync resolves the shared ref once and checks approved tags in the same GitHub request. An omitted `directory` keeps the v1 repository-root layout. Index paths are relative to the category directory. Published source paths and GitHub links include it. By default `RemoteIndexTree` reads a commit-pinned GitHub index or a configured HTTPS mirror. `GitTree` handles explicit local paths and offline mode. Both supply the same [source interface](sources/tree.ts). No author-controlled path, working file, archive script, Git hook or plugin entry point is executed. The offline reader rejects symlinks and submodules. Both readers bound input sizes and reject duplicate JSON keys, unknown fields and invalid UTF-8. A source refresh can use at most four concurrent readers. The private publication ledger binds verified entries to the source configuration, policy and validator version. Remote reuse also checks indexed hashes, release approvals and resolved GitHub tags. An independent npm registry is always rechecked.

Ideas keep the original registered IDs or contain bilingual plain text. Pets and themes use the [pinned public validation routines](verify/harness/NOTICE.md). ZIP entries are ordered and timestamped deterministically. Their byte digest and the SDK content digest are separate. The clock adapter checks the exact npm name, version, tag target, source commit, declared grants, Runtime API, static exported manifest, UI hashes, approved release and SHA-512. The [reviewed demo list](../config/releases.json) is maintained separately from submitted source locks. A verified digest without a reviewed build confers no install permission.

The default demo registry serves only reviewed Git archives on a dynamically bound loopback port. It has no upstream proxy or write operation. Configured test registries must also be loopback origins. Redirects, foreign tarball paths, extra runtime dependencies, dynamic definitions and undeclared executable files are rejected.

A previously unseen bad record is rejected independently. An unavailable remote index or failed remote file read aborts publication and preserves the active pointer. Unreadable offline sources keep their old cards in view-only mode. A security quarantine, source deletion or explicit withdrawal removes the detail from the new revision. Hidden items have only a direct reference. Pins are applied last. Conflicting target identities cannot replace an earlier owner. A changed install payload under the same version is quarantined.

The publisher writes immutable content first, verifies all references, checks governance again and atomically renames `current.json` on the same volume. A private journal associates the active pointer with its source commits, governance commit, run and version history. Readers always follow the pointer. Failed signatures or corrupted active files stop the switch. Superseded objects are immutable and may still exist, so a withdrawal prevents new trusted installs but cannot erase a previously downloaded archive.

## Checks

Run `pnpm check` and `pnpm test:core` with the catalog checkout available. Tests use temporary Git repositories, isolated state, ephemeral keys, real loopback listeners and the pinned SDK digest examples. For the integrated application also run `pnpm test` and `pnpm test:browser`.
