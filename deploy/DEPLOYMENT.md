# Deploy the unified marketplace

This guide sets up one publisher, one Admin process and one or four static sites on a single host. Start with the unified hub for the shortest path. Use the [isolated demo](#isolated-local-demo) only for local testing.

1. [Plan the deployment](#1-plan-the-deployment)
2. [Install the platform](#2-install-the-platform)
3. [Review the configuration](#3-review-the-configuration)
4. [Provision trust and Admin credentials](#4-provision-trust-and-admin-credentials)
5. [Check, publish and build](#5-check-publish-and-build)
6. [Run the Admin API and serve HTTPS](#6-run-the-admin-api-and-serve-https)
7. [Automate refresh and renewal](#7-automate-refresh-and-renewal)
8. [Verify the release](#8-verify-the-release)
9. [Operate and recover](#9-operate-and-recover)

## 1. Plan the deployment

```text
hh-market-catalog (four directories)      ---> sync engine <--- governance branch
                                                   ^                  ^
                                                   | jobs             | overrides
Admin Console --------------------------------> Admin API ------------+
                                                   |
                                                   +----------> SQLite counters

sync engine ---> signed registry ---> portal builder ---> static HTTPS sites
                                                                |
                                        +-----------------------+--------------+
                                        |                                      |
                             anonymous POST to Admin API             optional app preview
```

The sync engine resolves the shared GitHub ref once, reads all four category indexes and downloads only the required files at that commit. It validates packages and publishes to local disk. The builder verifies the signed pointer and copies the matching registry data into the static site. The browser checks the pointer against the hash embedded in its HTML. **Deploy the HTML and registry together after every publication**, including renewals that keep the same revision.

The thin Admin API shares the engine, its active catalog and the governance repository. It serves the console on a separate HTTPS hostname. Only the anonymous statistics operation is proxied from public sites. SQLite holds daily counts. Portal cards and details send `hiharness://market/import` with `kind`, `id` and the same-origin catalog pointer as `source`. The detail fallback retains `hiharness://market/open` for previews. A preview carries `v=1`, `registry`, `kind`, `source`, `slug` and `version`. An authenticated client can use the [bridge contract](../contracts/v1/bridge.openapi.json) under `/v1/market` for confirmed actions. The portal works without a client. Keep the bridge off the public proxy.

### Prerequisites

- [package.json](../package.json) requires Node.js `>=22.19.0` and selects pnpm `10.32.1`. The [CI setup](../.github/actions/check-inputs/action.yml) uses Node.js `22.23.2`. Use a Node build with `node:sqlite` and TypeScript stripping.
- Install Git on the service account's `PATH`. The package declares **no minimum Git version or OS restriction**. This example uses Linux, a POSIX shell, systemd, cron, Nginx with TLS, curl and the SQLite CLI. Use a persistent local filesystem with ownership, mode bits, hard links and atomic rename. Keep the clock synchronized.
- Provision a dedicated `market` user, a `market-web` group shared with the Nginx worker, and `/srv/market` owned by `market` with mode `0755`. Point DNS for `market.example.org` and `admin.example.org` at Nginx and issue certificates for your actual hosts. Substitute your hosts and paths consistently. A different port on the same hostname does not isolate cookies.
- Use a private terminal as `market` unless a step specifies the system administrator. The `ops` files, unit and proxy configuration below are **operator-created examples**. They are outside the checkout. The repository provides the engine, builder and request handlers.

## 2. Install the platform

Start in an empty deployment directory. Install only the platform. The publisher needs HTTPS access to `github.com` for ref resolution and `raw.githubusercontent.com` for the configured indexes and files. The catalog repository requires no local copy or manual update.

```sh
cd /srv/market
umask 077
node --version
pnpm --version
git --version
git clone --branch main https://github.com/JustFeng/hh-market.git
mkdir -p ops state sites
chmod 0755 sites
cd hh-market
pnpm install --frozen-lockfile
pnpm check
```

Save these assignments as `/srv/market/ops/market.env`. Use plain absolute paths so the shell and systemd can read the same file.

```ini
HH_MARKET_HOME=/srv/market/state
HH_MARKET_GOVERNANCE_REPO=/srv/market/hh-market
XDG_CONFIG_HOME=/srv/market/state/config
PORTAL_MODE=hub
SHOW_CROSS_NAV=true
```

In each new maintenance shell, run the following setup. Start with a clean environment, without demo settings or an inherited token override.

```sh
cd /srv/market/hh-market
umask 077
set -a
. /srv/market/ops/market.env
set +a
```

The platform checkout also holds the local `governance` branch for Admin overrides. Sync can read the remote-tracking branch on a fresh checkout. Create the local branch once before enabling Admin writes. Keep the working tree on `main`. Back up `governance` before replacing the platform checkout and never reset it during refresh.

```sh
git show-ref --verify --quiet refs/heads/governance || git branch --no-track governance origin/governance
git ls-tree -r --name-only governance
```

Expect `overrides/.gitkeep` or override JSON files. Without `HH_MARKET_HOME` the engine uses `~/.hh-market/demo`. Keep the state root and its `private/` directory owned by the service user with mode `0700` and outside all checkouts and web roots.

## 3. Review the configuration

### Sources

The CLI, cron job and Admin publisher use [config/sources.json](../config/sources.json) by default. Each stable `sourceId` selects one directory of the same repository. Its `kind` selects a portal category and `root` contains `<slug>/market.json`. Paths in the index, `root` and `indexPath` are relative to `directory` or to the repository root when omitted.

```json
[
  {"sourceId": "ideas", "kind": "idea", "repo": "JustFeng/hh-market-catalog", "directory": "ideas", "ref": "refs/heads/main", "indexPath": "index.json", "root": "items", "adapter": "git-idea"},
  {"sourceId": "pets", "kind": "pet", "repo": "JustFeng/hh-market-catalog", "directory": "pets", "ref": "refs/heads/main", "indexPath": "index.json", "root": "items", "adapter": "git-pet"},
  {"sourceId": "themes", "kind": "theme", "repo": "JustFeng/hh-market-catalog", "directory": "themes", "ref": "refs/heads/main", "indexPath": "index.json", "root": "items", "adapter": "git-theme"},
  {"sourceId": "plugins", "kind": "plugin", "repo": "JustFeng/hh-market-catalog", "directory": "plugins", "ref": "refs/heads/main", "indexPath": "index.json", "root": "items", "adapter": "git-npm"}
]
```

Set `ref` to `main`, `refs/heads/main`, a full tag ref or a pinned lowercase 40-hex commit. For GitHub, the publisher runs `git ls-remote` over HTTPS and pins the raw index and every file to the resolved SHA for that run. For example, the ideas index URL is `https://raw.githubusercontent.com/JustFeng/hh-market-catalog/<commit>/ideas/index.json`. A later publish resolves the branch again, even after a check.

To use a different source list, set `HH_MARKET_CONFIG=/srv/market/ops/sources.json` in `market.env` and restart Admin. The file can be the array above or an object with `sources` and optional `sourceRefs` keyed by source ID. `--config` overrides the environment file for one invocation. Keep the CLI and Admin on the same configuration and state directory.

```sh
pnpm market:sync --config /srv/market/ops/sources.json --mode check --source ideas
pnpm market:sync --mode publish
```

Inspect `sources[]` in the CLI JSON or authenticated `GET /api/v1/runs/<runId>`. Each entry identifies `sourceId`, `repo`, `ref`, `transport` and the resolved `commit`. Successful `remote-index` reads include `indexUrl` and `indexSha256`. The private publication journal records the run behind the active pointer. After an initial publication, unchanged items are reused from the verified snapshot when the index hashes, policy and validation inputs match. A failed index or file download, size violation or digest mismatch stops publication before replacing `current.json`.

For GitLab or another host, set `rawBaseUrl` to a trusted HTTPS directory such as `https://gitlab.example.org/team/hh-market-catalog/-/raw/{ref}/`. The optional `{ref}` expands to the short branch, tag or pinned SHA. A static mirror can also serve a fixed directory. The publisher uses this endpoint directly without contacting GitHub. The index may supply the upstream `commit`. Without a pin or supplied commit, the v1 `commit` field holds the first 40 hex characters of `indexSha256` as a content identifier, marked `commitSource: "index-digest"` in the run. Mirror files must match the index byte counts and hashes even if the branch moves. Use public, credential-free URLs without query strings or fragments. Redirects are rejected. Only isolated tests may use HTTP on `127.0.0.1` or `[::1]`.

#### Maintain the source index

On a source maintainer's machine, commit the item changes locally, then run the following from the platform checkout. Commit the resulting index in the source repository and push both commits together. `--check` compares the index with committed `HEAD` and exits nonzero if stale.

```sh
pnpm market:index --repo ../hh-market-catalog
pnpm market:index --repo ../hh-market-catalog --check
pnpm market:index --source ideas --check
```

The [SourceIndex schema](../contracts/v1/source-entry.schema.json) requires `schemaVersion: 1` and an `items` array. Each item has a `slug`, a UTC `updatedAt` and `files` with directory-relative `path`, exact `size` in bytes and lowercase `sha256`. Include the metadata and all referenced drafts, previews, manifests and assets. For reviewed plugins include the lock, the approved archive and the matching package files. The reader rejects duplicate keys, duplicate paths, traversal and unexpected file types. It limits an index to 2 MiB, a source to 4,096 files and 64 MiB of file data, a single file to 20 MiB and each request to 20 seconds. Adapters impose smaller limits for specific file types.

#### Optional offline sources

For an air-gapped publisher, provision a clone of `hh-market-catalog` with history and tags, bare or ordinary, under `HH_MARKET_SOURCES` (defaulting to the platform parent). Select local Git with `--offline` for a single run or `HH_MARKET_OFFLINE=1` for the service and cron.

```sh
HH_MARKET_SOURCES=/srv/market/sources pnpm market:sync --offline --mode publish
```

A config object can also set `sourceRoot` for offline mode or `sourcePaths` to select `local-git` only for named sources, for example `{"sourcePaths":{"ideas":"/srv/market/hh-market-catalog"}}`. The local reader reads committed Git objects directly and checks ancestry. It needs no index or source network access. `HH_MARKET_SOURCES` alone never switches the transport. Other supported settings are `governanceRepo`, `governanceRef` and `registryUrl`. Keep the governance ref unchanged with Admin.

### Routes and presentation

[config/routes.json](../config/routes.json) supplies these defaults.

```json
{
  "enabledMarkets": ["idea", "pet", "theme", "plugin"],
  "routes": {
    "idea": { "base": "/market/ideas/" },
    "pet": { "base": "/market/pets/" },
    "theme": { "base": "/market/themes/" },
    "plugin": { "base": "/market/plugins/" }
  },
  "basePath": "/",
  "allowedOrigins": []
}
```

Use trailing slashes, distinct local paths without the `basePath` prefix, and no overlapping category prefixes. English starts at `/market/` and Simplified Chinese at `/zh/market/`. Append `<sourceId>/<slug>/` to a category base for a detail page, for example `/market/pets/pets/demo-pet/`. The examples use `basePath: "/"`. With a mount prefix, include it in static URLs and proxy locations. The event URL always starts at `/api/v1/`. Pagination and search work on static sites. The [optional Node catalog endpoint](../web/README.md#search-page-and-import) uses the same verified cards.

| Deployment | Settings | What visitors see |
| --- | --- | --- |
| Unified hub | One origin, `PORTAL_MODE=hub` | Search and category links on one shared home. |
| Four dedicated homepages | One origin, `PORTAL_MODE=multi-home` | Each category has its own introduction and previews. The market home opens the first enabled kind. The default routes also emit `/ideas/`, `/pets/`, `/themes/`, `/plugins/` and their `/zh/` equivalents. |
| Split domains | Four origins, usually `PORTAL_MODE=multi-home` | Build once per origin with one local kind. Each gets its own index, details and objects, plus the shared manifest and visibility files. |

`split` is a layout, never a value of `PORTAL_MODE`. The [route parser](../web/portal/routes.js) accepts `PORTAL_MODE` and `SHOW_CROSS_NAV` (`true` or `false`) over optional `portalMode` and `showCrossNav` in JSON. `false` hides cross-navigation and preserves direct routes. `ENABLED_MARKETS` overrides `enabledMarkets` with a comma-separated, nonempty set of singular kinds. `PORTAL_ROUTES` selects a different routes file.

For a split pet site, the effective settings are `ENABLED_MARKETS=pet` and the following routes. Keep remote bases on explicitly allowed HTTPS origins. Omit remote entries for a standalone site. Only locale and theme cross origins.

```json
{
  "enabledMarkets": ["pet"],
  "basePath": "/",
  "allowedOrigins": ["https://ideas.example.org", "https://themes.example.org", "https://plugins.example.org"],
  "routes": {
    "idea": { "base": "https://ideas.example.org/market/ideas/" },
    "pet": { "base": "/market/pets/" },
    "theme": { "base": "https://themes.example.org/market/themes/" },
    "plugin": { "base": "https://plugins.example.org/market/plugins/" }
  }
}
```

The renderer below generates all four configurations from the default local bases. Keep the input routes local when generating the split sites. The pet example above shows the result for one site. Save `/srv/market/ops/sites.mjs` with the **one** origin list you need. Both processes use this list.

```js
export const origins = ['https://market.example.org']
```

For split deployment, replace that line with this list in **idea, pet, theme, plugin** order. Use distinct hosts and no trailing slashes.

```js
export const origins = [
  'https://ideas.example.org', 'https://pets.example.org',
  'https://themes.example.org', 'https://plugins.example.org'
]
```

### Publication policy

[config/policy.json](../config/policy.json) ships with these fields and values.

```json
{
  "schemaVersion": 1,
  "registryId": "demo",
  "publication": "local",
  "maxConcurrentSources": 4,
  "validitySeconds": 86400,
  "retainSnapshots": 10,
  "governanceRef": "refs/heads/governance",
  "tags": ["work", "learning", "companion", "minimal", "illustrated", "utility"],
  "codeRepos": { "plugins": "JustFeng/hh-market-catalog" },
  "pluginEvidence": ["provenance", "reviewed-build"],
  "distTags": ["latest", "next"],
  "requireSelfContained": true,
  "baseline": "576d3445c3cfd90e621d2a6424af7451f549c298"
}
```

Choose a stable `registryId` before provisioning a new registry. Use a lowercase letter followed by up to 63 lowercase letters, digits or hyphens. Keep the same ID in client trust settings. The example works with the shipped ID and a new key. Use separate state and trust for production and tests. The engine caps source concurrency at four, checks allowed tags and code repository aliases, issues 24-hour pointers and keeps ten distinct healthy rollback candidates. The retention setting limits history, without deleting old files. The publication target is local. Editing policy metadata does not upload files, confer plugin approval or bypass package checks.

## 4. Provision trust and Admin credentials

### Generate and pin the Ed25519 key

From the platform root with `market.env` loaded, run the following once on the trusted publisher. [prepare()](../core/index.ts) generates a key pair when needed and checks an existing pair. Capture the public bytes and identity independently of the content you will serve.

```sh
node --experimental-strip-types --input-type=module -e '
import { constants, copyFileSync, writeFileSync } from "node:fs"
import { createSyncEngine } from "./core/index.ts"
const { registryId, keyId, publicKey, root } = await createSyncEngine().prepare()
const pin = "/srv/market/ops/registry.pub"
copyFileSync(publicKey, pin, constants.COPYFILE_EXCL)
writeFileSync("/srv/market/ops/trust.json",
  JSON.stringify({ registryId, keyId, root, pin }), { flag: "wx", mode: 0o600 })
console.log({ registryId, keyId, publicKey, root })
'
```

`$HH_MARKET_HOME/keys/signing.pem` is the private PKCS#8 PEM. Never commit, distribute or serve it. Keep it at `0600` inside a `0700` directory, with a protected recovery copy. `keys/registry.pub` is the public SPKI PEM. Record its bytes, the returned `registryId` and `keyId` in the deployment trust store. The [key ID](../core/index/trust.ts) uses a literal `demo-` prefix even with newly generated keys. Do not infer trust from a fetched pointer. Protect the pins against replacement and distribute them to any clients through a trusted channel, together with the HTTPS registry root and last trusted sequence. A split portal mirrors only part of the registry. Give clients that require all four indexes a complete verified mirror.

### Initialize the Admin token

Run `pnpm admin:token init` once in a private interactive terminal. Store the single displayed token in a password manager. Later run `pnpm admin:token rotate` in the same environment to replace it. Both commands require terminal input and output. Never put the raw token in a URL, script, command argument or log.

The default directory is `$XDG_CONFIG_HOME/hh-market` or `$HOME/.config/hh-market`. Here it is `/srv/market/state/config/hh-market`. Keep the directory at `0700` and `admin.json` at `0600`, owned by `market`. The file contains only `version` and `sha256`. Authorization reloads it on every request and rotation invalidates sessions.

Alternatively inject `ADMIN_TOKEN_SHA256` into the daemon from a secret store. Use the 64 lowercase hex digits of SHA-256 over a 43-character base64url token generated from 32 random bytes, without a newline. This overrides the file and disables both token commands in that environment. Rotate the digest in the secret store and restart the daemon. Missing or invalid credentials prevent login.

## 5. Check, publish and build

Run the first complete sync with all four catalog directories. Stop on any nonzero exit and inspect the JSON report.

```sh
pnpm market:sync --mode check &&
pnpm market:sync --mode publish &&
cat "$HH_MARKET_HOME/public/registry/v1/current.json"
```

A check compiles candidates without switching the public pointer. Publication verifies immutable objects and snapshot files, rechecks governance, then atomically replaces `current.json`. Expect `state: "passed"`, an empty `issues` array and a `revision` on publish. The first sequence is 1. Keep `private/runs/`, `private/publications/` and `private/high-water.json` with this registry. Run reports contain relative files, JSON pointers and issue codes.

| Exit | Meaning | What to do |
| --- | --- | --- |
| 0 | Passed | Build and verify the site after a publish. |
| 2 | Partial | A publish **can already have switched the pointer**. Check the active revision and inspect rejected, view-only or withdrawn items. Resolve the issue or explicitly review the partial publication before deploying it. |
| 1 | Failure or invalid invocation | Inspect the report, ownership, refs, keys and active snapshot before retrying. Preserve the last good site. |

After initial publication, `pnpm market:sync --mode check --source ideas` and `pnpm market:sync --mode publish --source themes` target a single source. Other active categories are carried forward, with expired entries subject to view-only restrictions. For retried jobs use the same `--idempotency-key` for the **same** request. Use a new key for a new run, including renewal.

### Verify plugin releases

1. In the catalog, work inside `plugins/` and review the self-contained package under `packages/<slug>/`. The original `v1.2.3` tag still points to the pre-move code at repository root. Tag the code commit `v<version>`. Keep the tag and ancestry available. In `items/<slug>/market.json` set `target.lock` to `release.lock.json` and use the exact release version.
2. Put the [release lock](../contracts/v1/source-entry.schema.json) beside that entry. The shipped lock for `demo-clock` is shown below. The integrity is npm Subresource Integrity (SRI), `sha512-` plus the base64 digest of the exact compressed archive.

```json
{
  "schemaVersion": 1,
  "codeRepo": "plugins",
  "codeCommit": "575a9f8823494c8e066f95e36bda17f37863927a",
  "tag": "v1.2.3",
  "name": "@justfeng/hh-demo-clock",
  "version": "1.2.3",
  "pluginId": "demo-clock",
  "distTag": "latest",
  "integrity": "sha512-eoZnL8XXIrHNRYLQxFlviasx6rKDjO1eD4138nJUC0lFlZxemD5vUl3GqOJXvzM77f41CS7O3HWb8xjGBQq5CQ=="
}
```

3. Review the archive independently. For the default path, commit the exact archive to `releases/` in the plugin source and add the approved lock fields plus `sourceId` and `file` to the platform's [config/releases.json](../config/releases.json). The example uses `plugins` and `releases/justfeng-hh-demo-clock-1.2.3.tgz`. The adapter serves reviewed Git archives through a temporary loopback npm registry. This workflow makes no public npm upload.
4. Run `pnpm market:sync --mode check --source plugins`. For a reviewed build, the [adapter](../core/adapters/plugin.ts) checks the repository alias, independent approval, manifest, permissions, dist-tag and SRI against registry metadata and downloaded bytes. GitHub sync verifies the release tag target. Remote sync checks each inspected member against its indexed package file at the catalog revision. Static mirrors rely on the approved lock for tag identity. Only offline Git checks local ancestry and reads package files from the tagged commit. A moved dist-tag is tolerated only for a previously matching integrity and dist-tag. Publish new versions for changed bytes.
5. For isolated registry testing, `HH_MARKET_NPM_REGISTRY` or `registryUrl` accepts only an HTTP(S) origin on a numeric local loopback interface. The [registry reader](../core/sources/registry.ts) rejects redirects and foreign tarball paths. With a configured registry a lock may omit all three of `codeRepo`, `codeCommit` and `tag`. Without approved matching code the result is `digest-only` and view-only. The default path rejects unreviewed releases. Treat the bundled clock as a demo package. Review real production packages and their distribution channel separately.

### Build a complete static release

The plain `pnpm web:build` command writes `web/dist/` and defaults to fixed-clock fixtures when `REGISTRY_ROOT` is absent. For a live build, [web/snapshot.mjs](../web/snapshot.mjs) needs the local `REGISTRY_ROOT`, pinned `REGISTRY_ID`, `REGISTRY_KEY_ID`, `REGISTRY_PUBLIC_KEY` (a PEM path) and positive `REGISTRY_MIN_SEQUENCE`. Use the protected publisher watermark as the floor. Never lower it to make a build pass.

Save this as `/srv/market/ops/render.mjs`. It calls the same [builder](../web/build.mjs) with explicit outputs, using [routePlan](../tools/serve/sites.ts) for split sites. It stages all sites together and switches one symbolic link. Only the resulting site directories become web roots.

```js
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, renameSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../hh-market/web/build.mjs'
import { routePlan } from '../hh-market/tools/serve/sites.ts'
import { origins } from './sites.mjs'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
const trust = json('/srv/market/ops/trust.json')
const watermark = join(process.env.HH_MARKET_HOME, 'private/high-water.json')
const before = json(watermark)
const routes = json(process.env.PORTAL_ROUTES || 'config/routes.json')
assert([1, 4].includes(origins.length))
const plans = origins.length === 1 ? [routes] : routePlan(routes, origins, 'split')
const release = mkdtempSync('/srv/market/sites/release-')
for (const [index, config] of plans.entries()) {
  const out = join(release, new URL(origins[index]).hostname)
  const env = {
    ...process.env,
    ...(origins.length === 4 && { ENABLED_MARKETS: config.enabledMarkets.join(',') }),
    REGISTRY_ROOT: trust.root,
    REGISTRY_ID: trust.registryId,
    REGISTRY_KEY_ID: trust.keyId,
    REGISTRY_PUBLIC_KEY: trust.pin,
    REGISTRY_MIN_SEQUENCE: String(before.sequence)
  }
  const { site, pages } = build({ env, config, out })
  assert.equal(site.sequence, before.sequence)
  assert.equal(site.pointerHash, before.hash)
  console.log(out, site.mode, site.enabled, pages, site.sequence)
}
execFileSync('chmod', ['-R', 'u=rwX,go=rX', release])
assert.deepEqual(json(watermark), before)
const next = release + '.link'
symlinkSync(release, next)
renameSync(next, '/srv/market/sites/live')
```

From the platform root with `market.env` loaded, run the renderer. Serialize deployments and wait for the publisher to finish first. A failed build leaves `live` unchanged. Retry if a concurrent publication changed the watermark. Remove unused staging and superseded release directories after checking which one is live. Keep publisher history separately.

```sh
node --experimental-strip-types /srv/market/ops/render.mjs
```

To change presentation, edit `market.env`, reload it and render again. For split deployment, change `sites.mjs` too, add the matching DNS, certificates and proxy sites, and restart Admin to update the reporting origin list. A live snapshot renewal needs a new build even when the revision stays the same.

## 6. Run the Admin API and serve HTTPS

### Connect the live catalog

[admin/cli/serve.ts](../admin/cli/serve.ts) uses an offline fixture adapter and cannot publish. For a real service, save the following as `/srv/market/ops/admin.mjs`. It wires [createAdmin](../admin/api/index.ts) to [createSyncEngine](../core/index.ts) once and exposes two private Unix sockets. Nginx terminates TLS. Only the reporting socket is reachable through a public site.

```js
import { createServer } from 'node:http'
import { chmodSync } from 'node:fs'
import { once } from 'node:events'
import { createAdmin, ApiError } from '../hh-market/admin/api/index.ts'
import { createSyncEngine, MarketError } from '../hh-market/core/index.ts'
import { origins } from './sites.mjs'

const engine = createSyncEngine()
await engine.idle()
const adapt = fn => async input => {
  try {
    return await fn(input)
  } catch (error) {
    if (error instanceof MarketError && error.code === 'conflict') throw new ApiError(409)
    if (error instanceof MarketError && error.code.startsWith('invalid_')) throw new ApiError(400)
    throw error
  }
}
const admin = createAdmin({
  origin: 'https://admin.example.org',
  reportingOrigins: origins,
  governanceRepo: engine.config.governanceRepo,
  sourceIds: engine.config.sources.map(source => source.sourceId),
  catalog: engine.catalog,
  core: {
    enqueueSync: adapt(engine.enqueueSync),
    getRun: engine.getRun,
    listRuns: adapt(engine.listRuns)
  }
})
const servers = []
for (const [name, handler] of [['admin', admin.handle], ['events', admin.report]]) {
  const path = '/run/hh-market/' + name + '.sock'
  const server = createServer(handler)
  server.listen(path)
  await once(server, 'listening')
  chmodSync(path, 0o660)
  servers.push(server)
}
let closing = false
async function stop() {
  if (closing) return
  closing = true
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
  await engine.idle()
  admin.close()
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
```

Use exactly one process. Session state and rate limits live in memory. A restart signs users out. The Admin origin and each reporting origin must be exact HTTPS origins, including any non-default port. Keep the original `Host` and `Origin`. The limiter sees the socket peer and ignores forwarded addresses. Behind this proxy, clients share a bucket (120 events per minute per peer, 2,400 globally). Monitor `429` and `Retry-After` and protect the Admin host with appropriate edge access controls. Omit sensitive headers, request bodies and cookies from logs.

### Start at boot

As a system administrator, save `/etc/systemd/system/hh-market.service`. Adjust the Node executable and `PATH` for your installation, including Git. Give the Nginx worker membership in `market-web` and restart it after changing its groups. The [runtime directory](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#RuntimeDirectory=) must be writable only by the service user.

```ini
[Unit]
Description=Marketplace administration and anonymous statistics
After=network.target

[Service]
Type=simple
User=market
Group=market-web
WorkingDirectory=/srv/market/hh-market
Environment=PATH=/usr/local/bin:/usr/bin:/bin
EnvironmentFile=/srv/market/ops/market.env
RuntimeDirectory=hh-market
RuntimeDirectoryMode=0750
UMask=0077
ExecStart=/usr/bin/node --experimental-strip-types /srv/market/ops/admin.mjs
Restart=on-failure
RestartSec=5
TimeoutStopSec=120

[Install]
WantedBy=multi-user.target
```

```sh
systemctl daemon-reload
systemctl enable --now hh-market.service
systemctl status hh-market.service
```

On macOS, use a `launchd` LaunchDaemon with `ProgramArguments` for the absolute Node path, `--experimental-strip-types` and the script. Set `WorkingDirectory`, `UserName`, `GroupName`, `EnvironmentVariables`, `RunAtLoad` and `KeepAlive`. Provide the same environment and a protected socket directory recreated at boot, adjusting the script and proxy paths together. Keep the Node process in the foreground under its supervisor.

### Configure Nginx

Include these blocks in the Nginx `http` context with standard MIME types loaded. Set the certificate and key paths to your issued files. The example uses the [Unix socket upstream syntax](https://nginx.org/en/docs/http/ngx_http_upstream_module.html#server) and [explicit proxy headers](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header). On each public origin, proxy only `POST /api/v1/stats/events` to `admin.report`. Route the separate Admin origin to `admin.handle`.

```nginx
upstream market_admin {
    server unix:/run/hh-market/admin.sock;
}
upstream market_events {
    server unix:/run/hh-market/events.sock;
}

server {
    listen 443 ssl;
    server_name market.example.org;
    ssl_certificate     /etc/nginx/tls/market.example.org/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/market.example.org/key.pem;
    root /srv/market/sites/live/market.example.org;
    index index.html;
    access_log off;

    location = / { return 302 /market/; }
    location = /.market-build { return 404; }
    location = /api/v1/stats/events {
        if ($request_method != POST) { return 405; }
        client_max_body_size 1k;
        proxy_cache off;
        proxy_set_header Host $http_host;
        proxy_set_header Cookie "";
        proxy_set_header Authorization "";
        proxy_pass http://market_events;
    }
    location ^~ /api/ { return 404; }
    location = /registry/v1/current.json {
        etag off;
        if_modified_since off;
        add_header Cache-Control "max-age=0, must-revalidate" always;
    }
    location ~ ^/registry/v1/(snapshots|objects)/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
    }
    location / {
        etag off;
        if_modified_since off;
        add_header Cache-Control "no-cache" always;
        try_files $uri $uri/ =404;
    }
}

server {
    listen 443 ssl;
    server_name admin.example.org;
    ssl_certificate     /etc/nginx/tls/admin.example.org/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/admin.example.org/key.pem;
    access_log off;
    add_header Cache-Control "no-store" always;

    location / {
        proxy_cache off;
        proxy_hide_header Cache-Control;
        proxy_set_header Host $http_host;
        proxy_pass http://market_admin;
    }
}
```

For split deployment, repeat the public server block with the hostname, certificate paths and document root for each site. Keep one pair of upstreams and one Admin host. Expose only the built directories. Never mount the checkout, `ops`, the state root or the SQLite directory. Verify the configuration as a system administrator with `nginx -t`, then start Nginx or reload an existing instance with `nginx -s reload`.

### Session and CSRF contract

The [Admin API](../contracts/v1/admin.openapi.json) accepts `POST /api/v1/session` with JSON containing just `token` and the exact Admin `Origin`. The response contains `expiresAt` and `csrfToken` and sets `__Host-market_session` with `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, no Domain and a 1,800-second lifetime. Preserve the cookie attributes. The console handles this automatically.

For authenticated writes send the cookie, matching `Origin`, `Content-Type: application/json` and `X-CSRF-Token` with the session value. Sync and override writes also need a unique `Idempotency-Key`. Overrides require the item's quoted `If-Match` value. Login and anonymous event reporting omit session authentication. Never give the portal an Admin token or session.

## 7. Automate refresh and renewal

### Scheduled publishing on the host

Publishing signs a new sequence even when content is unchanged. Schedule a full refresh well before `expiresAt`. Save this as `/srv/market/ops/refresh.sh`, owned by `market`. It runs publication directly against the configured indexes and stops before rendering on a nonzero result. Keep application updates and governance changes separate.

```sh
#!/bin/sh
set -eu
umask 077
cd /srv/market/hh-market
set -a
. /srv/market/ops/market.env
set +a
pnpm market:sync --mode publish
node --experimental-strip-types /srv/market/ops/render.mjs
```

Run `/bin/sh /srv/market/ops/refresh.sh` once as `market`. Verify the served sequence and expiry. Then add this to that user's crontab, adjusting `PATH` to include the pinned tools. The example uses Linux [flock](https://man7.org/linux/man-pages/man1/flock.1.html) from util-linux to serialize refreshes. Monitor failures, partial runs and the **served** expiry, including when a remote read prevents renewal.

```cron
PATH=/usr/local/bin:/usr/bin:/bin
17 * * * * flock -n /srv/market/state/refresh.lock /bin/sh /srv/market/ops/refresh.sh
```

### GitHub Actions and source events

[validate.yml](../.github/workflows/validate.yml) checks pull requests against `main`. [sync.yml](../.github/workflows/sync.yml) requests checks at minute 17 of every UTC hour. Manual dispatch accepts `source` equal to `all`, `ideas`, `pets`, `themes` or `plugins`. Both workflows use read-only repository permissions. **Neither publishes, uploads a site nor refreshes the production host.** Keep the signing key off these runners.

For event-driven checking, have a trusted source automation send a [repository dispatch](https://docs.github.com/en/rest/repos/repos#create-a-repository-dispatch-event) to `POST /repos/JustFeng/hh-market/dispatches` on the GitHub API. Replace the example number below with the numeric ID from `gh api repos/JustFeng/hh-market-catalog --jq .id`. A dispatch checks all four categories.

```json
{
  "event_type": "market-source",
  "client_payload": {
    "repo": "JustFeng/hh-market-catalog",
    "repositoryId": 12345,
    "ref": "refs/heads/main"
  }
}
```

[tools/sync/event.ts](../tools/sync/event.ts) requires exactly those three payload keys, the numeric ID fetched from GitHub by the workflow (`HH_MARKET_CATALOG_ID`) and the matching repository and ref in `config/sources.json`. It checks the catalog using the GitHub run ID for idempotency. For event-driven **deployment**, use a separate trusted webhook receiver or deployment runner. Verify the sender's signature, reject replays, allow only the configured source and ref, then queue the same locked host refresh command as cron. Use fixed commands and the approved source configuration. No public webhook receiver ships with this app. The authenticated Admin `POST /api/v1/sync` route accepts `{"mode":"publish","sourceId":"ideas"}` directly. It queues work and returns `202` with `runId`. After a passing run, render the site.

## 8. Verify the release

Run the following on the host with the maintenance environment loaded. Replace the sample domains. Repeat for every public origin. The byte comparison checks the exact pointer already verified by the renderer.

```sh
curl -fsS https://market.example.org/registry/v1/current.json -o "$HH_MARKET_HOME/private/served.json" &&
cmp "$HH_MARKET_HOME/private/served.json" "$HH_MARKET_HOME/public/registry/v1/current.json"
curl -fsSI https://market.example.org/market/
curl -fsSI https://market.example.org/zh/market/
curl -fsS -D - -o /dev/null https://admin.example.org/admin/login/
curl -sS -o /dev/null -w '%{http_code}\n' https://market.example.org/api/v1/items
curl -sS -o /dev/null -w '%{http_code}\n' https://admin.example.org/api/v1/items
```

- `cmp` should be silent and exit zero. Check the pinned identifiers, increasing `sequence` and future `expiresAt`. The hub and login should return 200. Expect `no-cache` for HTML on the portal and `no-store` for Admin. The last two requests must return 404 and 401 respectively. A 502 suggests an unavailable listener or socket permission error.
- Open `/market/?theme=light` and `/zh/market/?theme=dark`. Toggle Light and Dark in both languages, follow a category and open a detail page. Check for successful loads of `/registry/v1/current.json`, `/registry/v1/snapshots/<revision>/manifest.json` and the enabled category indexes beneath that snapshot. Inspect the immutable cache headers. For split sites, test cross-site navigation and confirm disabled indexes are absent. A pointer hash mismatch usually means mixed generations or stale HTML. Revalidate both at the edge.
- Sign in at `/admin/login/` or `/zh/admin/login/` on the Admin origin. Open **Sync Runs** and **Item Governance**. Check the latest publish revision and governance commit against the active catalog. Use **Run check** to exercise a job without publishing.
- Test one verified download in a staging browser and inspect **Download & Version Stats**. Alternatively use the following request on a staging deployment containing the ready sample pet. This adds one real count. Substitute an exact active ID and version for other catalogs.

```sh
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H 'Origin: https://market.example.org' \
  -H 'Content-Type: application/json' \
  --data '{"id":"pet/pets/demo-pet","version":"1.0.0","event":"download"}' \
  https://market.example.org/api/v1/stats/events
```

Expect 204 and one additional download on the UTC day in authenticated `GET /api/v1/stats/summary`. The [event contract](../contracts/v1/stats.schema.json) permits only `id`, `version` and `event` (`download`, `install` or `update`). Omit credentials and retries. A valid but unavailable item/version returns 404. A preview, prompt copy or app link does not count as a download.

## 9. Operate and recover

### Hide, withdraw or restore an item

In **Item Governance**, select **Manage**, choose **Hide**, **Withdraw** or **Restore**, enter a short public reason and select **Confirm**. Admin commits one override to the dedicated local branch with a conditional ref update, then queues a source publish. It never pushes the branch to a remote. A 409 means the record changed. Refresh and review it before resubmitting.

Alternatively, use a controlled Git working copy of the dedicated governance repository on branch `governance`. Preserve `overrides/.gitkeep` if present. Commit just `overrides/<kind>/<sourceId>/<slug>.json` and fast-forward that branch in the dedicated repository. For `overrides/pet/pets/demo-pet.json` use this [override shape](../contracts/v1/override.schema.json), with the actual UTC update time.

```json
{
  "id": "pet/pets/demo-pet",
  "visibility": "hidden",
  "pin": null,
  "reason": "Pending review",
  "updatedAt": "2026-01-01T00:00:00.000Z"
}
```

`normal` lists the item. A positive integer `pin` sorts lower values first. `hidden` removes it from listings but keeps direct access via `unlisted.json`. `withdrawn` removes its current detail and adds the ID to `withdrawn.json`. It cannot erase older downloads or cached bytes. Use a nonblank redacted reason of at most 500 characters. Git history may become public.

After a direct Git change, run a check and publish. After a console change, follow `GET /api/v1/runs/<runId>` until it passes. Check `X-Governance-Commit` against `X-Active-Governance` and `X-Active-Revision` against the run revision on authenticated `GET /api/v1/items`. **Run the renderer again** and verify the public pointer, listing and direct URL. The production example does not watch the filesystem. A newly queued job or a Git commit alone does not update the public site.

### Roll back a publication

Pause scheduled and event-driven refreshes and coordinate Admin writes. Run `pnpm market:history`. Select the full 64-hex `revision` of a previously healthy entry, then enter it at the prompt below.

```sh
printf 'Healthy revision: '
read -r REVISION
pnpm market:rollback --revision "$REVISION"
```

On a passing result, run `node --experimental-strip-types /srv/market/ops/render.mjs` and repeat the release checks. The engine revalidates current sources, applies current governance and preserves withdrawals and quarantine restrictions. It signs a **higher sequence**. The resulting revision can differ from the selected one. Never copy an older `current.json` into place or lower the watermark. If the revision is unavailable, choose an eligible history entry. Correct the source problem before resuming normal publication so the next refresh does not reintroduce it.

### Persist and back up statistics

The service creates `$XDG_CONFIG_HOME/hh-market/stats.sqlite` beside `admin.json`. In this deployment the path is `/srv/market/state/config/hh-market/stats.sqlite`. Keep it on persistent local storage. [The store](../admin/stats/store.ts) uses WAL and one row per UTC date, ID and literal version. Use the [SQLite CLI backup](https://www.sqlite.org/cli.html) for a consistent copy while the service is running. Copying just the live main file can miss WAL contents.

```sh
umask 077
mkdir -p "$HH_MARKET_HOME/backups"
db="$XDG_CONFIG_HOME/hh-market/stats.sqlite"
backup="$HH_MARKET_HOME/backups/stats-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
sqlite3 "$db" ".backup '$backup'"
sqlite3 "$backup" 'PRAGMA integrity_check;'
```

Expect `ok`. Move a protected copy off host. To restore, stop the service, set aside the existing database and its WAL and shared-memory files together, install the verified backup as `stats.sqlite` with service ownership and `0600` mode, restart and check the summary. Separately back up the signing keys, trust pins, configuration, governance Git repository, registry and private journals as a consistent set while publishers are stopped. Preserve the highest trusted sequence during recovery.

## Isolated local demo

Use a fresh shell, a separate demo checkout of the platform and OpenSSL for demo certificate generation. Keep this checkout separate from the production governance branch. Use a short, private temporary path outside every checkout, and keep the same terminal for all commands.

```sh
cd "$HOME/hh-market"
umask 077
HH_MARKET_HOME=$(mktemp -d)
export HH_MARKET_HOME
export XDG_CONFIG_HOME="$HH_MARKET_HOME/config"
pnpm demo:prepare
pnpm admin:token init
pnpm market:sync --mode check
pnpm demo:start
```

Save the one-time demo token. Use the returned portal and Admin URLs. Trust the printed certificate only in an isolated client, or use `curl --cacert` with its path. The demo generates local keys and TLS material, publishes at startup and watches for pointer changes. To try the split layout and then stop this instance, run the following in the same environment.

```sh
pnpm demo:start --mode multi-home --layout split
pnpm demo:stop
```

Keep demo state separate from production. The [demo launcher](../tools/README.md) uses temporary listeners and local trust. It never deploys a public site or pushes governance changes.
