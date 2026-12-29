# Market protocol v1

All JSON uses UTF-8 without a byte order mark. Reject duplicate keys, extra fields and untrusted paths before use. Validate documents against JSON Schema 2020-12 with format assertions enabled. Schema identifiers under `market.example.org` are offline identifiers. Breaking changes require a new protocol version.

## Wire records

| Document | Contract |
| --- | --- |
| Source `market.json` | [SourceEntry](source-entry.schema.json), with `$defs/SourceConfig` for one source and `$defs/ReleaseLock` for a plugin lock |
| Published detail | [MarketItem](market-item.schema.json), keyed by `kind/sourceId/slug` |
| Mutable pointer | [Current](current.schema.json) |
| Snapshot root | [Manifest](manifest.schema.json), with `$defs/Unlisted` and `$defs/Withdrawn` for mandatory status files |
| One category | [Index](index.schema.json) |
| Governance record | [Override](override.schema.json) |
| Private sync result | [Run](run.schema.json) |
| HTTP | [Administration](admin.openapi.json) and [authenticated Gateway bridge](bridge.openapi.json) |
| App links | [Accepted and rejected vectors](links.json) |
| In-app discovery | [Catalog sample](fixtures/catalog.json) and `Catalog` in the [bridge](bridge.openapi.json) |
| Anonymous statistics | [Wire schema](stats.schema.json), [SQLite table](stats.sqlite.sql) and [samples](fixtures/stats.json) |

Validate field relationships after schema validation. Require the entry slug, directory, source kind, normalized ID, manifest identity, version and signed detail path to agree. A private source omits `publicUrl`. The source path names the repository-relative `market.json`. Use the latest effective content commit time for `updatedAt`. A pet version is an opaque string. Keep the registry version, lock, tag, plugin metadata and exported manifest consistent. A code-backed lock carries all three of `codeRepo`, `codeCommit` and `tag`. A digest-only lock omits all three and allows viewing only.

The published plugin example models a reviewed demo build. Its source tag fixes the actual code commit separately from the catalog commit. A fixture label cannot grant trust to a future package. Require independent build approval, permission review and integrity verification at the installation boundary. Never execute source modules as part of sync.

The four default source configurations share a repository and resolved commit. An optional `directory` scopes `indexPath`, `root`, package files and releases within the repository. Omitting it keeps repository-relative paths. The signed item path always includes the full path from the Git root. Historical signed fixtures retain their original commits and URLs.

## Signed registry and canonical bytes

The [fixture registry](fixtures/registry/v1/) is a complete offline test tree. Start with [vectors.json](fixtures/vectors.json) and its fixed UTC clock, minimum sequence per case and pinned [Ed25519 SPKI public key](fixtures/demo-public.pem). This key has no deployment authority. No signing key is distributed. A live publisher must generate a separate key pair.

1. Read the specified pointer relative to `fixtures/`. Remove only `signature`. Verify the Ed25519 signature over the UTF-8 RFC 8785 canonical JSON bytes. Signatures use padded standard Base64. Bind the expected registry and key ID, enforce `issuedAt <= now < expiresAt`, and reject a sequence below the highest trusted sequence. A new publication or rollback must advance the sequence.
2. Resolve `snapshots/{revision}/manifest.json` under the registry root and verify the exact file bytes against `manifestSha256`. Hash every linked file as stored, including whitespace. SHA-256 is lowercase hex. Follow the four unique category indexes, `unlisted.json` and `withdrawn.json` relative to the snapshot. Require consistent revision, registry, category, count, identity and digest at each step.
3. A listed card points to `items/{kind}/{sourceId}/{slug}.json`. Hidden records live in `unlisted.items[id]` as `{detailPath,detailSha256,availability}` and permit direct lookup. Withdrawals live in `withdrawn.items` as a sorted ID array. Withdrawn IDs have no current detail or card. Require disjoint sets. Enforce withdrawal before visibility and pinning. Reject installation when availability is `view-only`.
4. For each listed or hidden detail, collect `{id,detailSha256,availability,visibility}` with visibility `normal` or `hidden`. Sort by ascending ASCII ID. The revision is SHA-256 over the RFC 8785 bytes of `{schemaVersion:1,registryId,items,withdrawn}`, where `items` is this sorted array and `withdrawn` is the sorted array of revoked IDs. Publication times, signature, sequence, revision and snapshot paths stay out of this input. The detail digest binds its content timestamp and optional pin. A renewal can reuse a revision. A rollback reapplies the latest withdrawals.
5. Resolve `objects/{sha256}.{ext}` relative to the registry root. Check length, media type, extension and SHA-256 against the referenced bytes. The normalized asset content digest comes from the pinned hi harness SDK and identifies imported content independently of ZIP compression. The npm SHA-512 SRI applies to the exact compressed package bytes.

The baseline fixture has all six entries at sequence 42. The governed snapshot hides the reading draft, withdraws the clock and makes the illustrated theme view-only. Sequence 44 preserves those restrictions. Bad signatures, a wrong signing key, expiry, rollback, a bad manifest digest and a mismatched version have separate expectations. Use these fixtures with the test clock even after the example pointer expires.

## Portal browsing and import

The web catalog query `GET /api/v1/catalog?kind=theme&page=1&pageSize=12` returns `{items,page,pageSize,total}` after applying filters. It includes pets on sites that publish them. The authenticated Admin `/api/v1/items` accepts numbered pages in addition to the existing cursor mode. Neither query modifies the signed index format or grants installation authority.

The web action sends `hiharness://market/import?kind=idea&id=idea%2Fideas%2Freading-notes&source=https%3A%2F%2Fmarket.example.org%2Fregistry%2Fv1%2Fcurrent.json`. The three values are the singular kind, full v1 ID and the same-origin catalog pointer. The receiving client determines registry trust and asks for confirmation. The legacy `/open` preview contract below remains available on details.

## Discovery in the app

Open a preview with `hiharness://market/open?v=1&registry=demo&kind=pet&source=pets&slug=demo-pet&version=1.0.0`. The same route handles ideas, themes and plugins. A link grants no installation rights. Pet discovery stays on the web. Keep pet links, archive verification and withdrawal checks available even though pets are absent from the in-app list and search.

Use the authenticated `GET /v1/market/catalog?registry=demo` to load the idea, theme and plugin indexes. Add `&kind=idea`, `&kind=theme` or `&kind=plugin` to load just one. Reject duplicate or unknown parameters and explicit `kind=pet` with `400 invalid_request`. The registry is a configured ID. Refuse an untrusted ID with `403 untrusted_registry`.

The Runtime verifies the original signed pointer, manifest and selected indexes on the same revision, including both governance files. Return `{current,indexes}` with only the requested listed categories. Reject a snapshot with hidden or withdrawn IDs in the indexes. The signature covers the pointer, and the Runtime verifies the linked file bytes before projecting the response. Do not recompute file digests from a reserialized response. Search the localized cards in the client. Resolve details again before a preview or write. A web pet link must also fail after withdrawal.

## Anonymous counts

`POST /api/v1/stats/events` accepts one JSON object with exactly `id`, `version` and `event`. Reporting clients omit credentials. A portal can use a same-origin route to this public operation without exposing administration routes. Apply bounded per-source and global rate limits, return `429` with `Retry-After` on excess and discard transient limiting state after its window. Validate the stable item ID and exact published version. Never persist request metadata, identifiers for people or devices, or individual event records. Never log request bodies. Reject client-supplied timestamps and quantities.

- Report `download` once after receiving the full resource.
- Report `install` for a confirmed first installation or import, and `update` for a confirmed replacement. Use the resulting version. A preview or failed operation does not count.
- The server derives the UTC day, atomically increments one counter and returns `204`. A reporting failure does not block the action. These are aggregate event counts. Avoid automatic retries because the endpoint stores no per-event identifiers.

The authenticated `GET /api/v1/stats/summary` returns `{items,nextCursor}`. Each row has `day,id,version,downloads,installs,updates`. Optional `from` and `to` are inclusive UTC dates. Filter by `id` and paginate with `cursor` and `limit`. Keep versions separate when displaying a distribution. The [sample](fixtures/stats.json) includes a synthetic earlier version for aggregation tests only.

## Consumer boundaries

- The legacy `/open` link payload is `{v:1,registry,kind,source,slug,version}`. Reject unrecognized authority, path, keys, duplicates, invalid UTF-8 or percent encoding and input over 2048 bytes. Decode once. Registry and version checks use trusted configuration and the current snapshot. An accepted link opens a preview. Each write requires a fresh resolution and explicit confirmation.
- The [bridge](bridge.openapi.json) paths are relative to `/v1/market`. Use the existing authenticated identity and SDK. Match the previous revision and detail digest on archive reads and installs. For plugins pass `installationId: null` for a new installation or the current UUID for replacement. A 409 requires another preview. An absent bridge falls back to manual actions.
- The [admin API](admin.openapi.json) paths are relative to `/api/v1`. Login and anonymous event reporting are the only operations that omit the session check. A 202 response confirms queuing. Show an effective change only after the run, governance commit and active snapshot agree. ETags include their quotes. Submit a nonblank, redacted reason of at most 500 characters. Lower positive pins sort first. Missing approval information has review state `unknown`.
- The core calls are `enqueueSync({sourceId?,mode,idempotencyKey}) → Promise<{runId}>`, `getRun(runId) → Promise<Run>` and `listRuns({sourceId?,cursor?,limit?}) → Promise<{items:Run[],nextCursor:string|null}>`. Modes are `check` and `publish`. The run counts describe checked records, visible ready and view-only records, hidden records, withdrawals and rejections. Issues carry relative files and RFC 6901 JSON Pointers. Lists default to 30 entries and allow at most 100.
- The web shell interface is `mountShell(root,{locale,theme,section,onLocale,onTheme}) → dispose`, with `en` or `zh-CN`, `light` or `dark`, and `portal` or `admin`. The shell module and token stylesheet belong under `web/shell/`.
