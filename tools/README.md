# Run the local market

Use Node.js 22.23.2, pnpm 10.32.1, Git, OpenSSL and a user-owned state directory outside every checkout. Chrome is needed for the browser suite. The admin tests also require Python 3 and an OpenSSL version with `-addext`. Public source reads need no deployment credentials.

## Prepare a clean checkout

```sh
git clone https://github.com/JustFeng/hh-market.git
cd hh-market
pnpm install --frozen-lockfile
pnpm demo:prepare
pnpm admin:token init
pnpm market:sync --mode check
pnpm market:sync --mode publish
pnpm demo:start
```

The token initializer is interactive and prints the token once. See the `admin/README.md` guide for secure storage and rotation. Use `pnpm admin:token rotate` when a token already exists. Never place the token in a URL or a source file.

Preparation resolves the shared catalog ref, checks all four category indexes and governance, records the selected commits and creates a demo signing key, TLS material and private state. A fresh platform clone gets a local governance ref from the remote-tracking ref if needed. The launcher never pushes governance. For separate test data, initialize a dedicated bare repository before running the commands.

```sh
export HH_MARKET_HOME="$(mktemp -d)"
export XDG_CONFIG_HOME="$HH_MARKET_HOME/config"
export HH_MARKET_GOVERNANCE_REPO="$HH_MARKET_HOME/governance.git"
git init --bare "$HH_MARKET_GOVERNANCE_REPO"
git -C "$HH_MARKET_GOVERNANCE_REPO" fetch "$PWD" refs/remotes/origin/governance:refs/heads/governance
```

Use the same environment for prepare, token initialization, sync, start and stop. The default state root is `~/.hh-market/demo`. By default sync reads public GitHub indexes over HTTPS. See [source configuration](../deploy/DEPLOYMENT.md#sources) for repository selection, mirrors and index maintenance. Keep existing state and private directories owner-only. To remove a disposable demo, stop it first and remove only its dedicated state directory. No system certificate store or daily client configuration is modified.

## Browse and switch modes

```sh
pnpm demo:start --mode hub --layout unified
pnpm demo:start --mode multi-home --layout unified
pnpm demo:start --mode multi-home --layout split
pnpm demo:start --mode hub --layout split
pnpm demo:stop
```

Start publishes locally and returns the site URLs, dedicated admin login, signed registry, npm registry, certificate path, version, sequence and optional client status. A repeated start in the same state directory switches the portal generation in place. The registry, administration listener, sessions and npm service remain shared. Each split site mirrors only its own category indexes, details and resource bytes. English uses `/market/` and Chinese uses `/zh/market/`. The browser offers `hiharness://market/import` and retains `hiharness://market/open` for older clients. The demo serves paged search at `GET /api/v1/catalog?kind=pet&page=1&pageSize=12`. A pointer change refreshes the portal after verification. Stop uses a private control socket and an instance ID. It never terminates a process by a recycled PID.

The public sites use the operating system's numeric loopback address. The admin console uses a separate, verified loopback hostname because cookies are shared across ports on one host. Preparation prints the expected certificate identities. To use a browser-trusted certificate, set `HH_MARKET_TLS_CERT` and `HH_MARKET_TLS_KEY` to PEM paths from your trusted local issuer that include both names. Otherwise a development certificate is created in the private state directory for seven days. Explicitly trust that certificate in an isolated test client or pass its path to `curl --cacert`. Do not disable verification globally.

The portal builder consumes a verified registry root. Use `pnpm web:build` to build the bundled fixed-clock fixture, or supply `REGISTRY_ROOT`, `REGISTRY_ID`, `REGISTRY_KEY_ID`, `REGISTRY_PUBLIC_KEY` and `REGISTRY_MIN_SEQUENCE` for a live build. The launcher supplies these values directly to `web/build.mjs`. The admin listener uses `admin/api/index.ts` and the real [core adapter](../core/README.md). Only the anonymous statistics handler is mounted on the portal origins.

## Sync and recover

```sh
pnpm market:sync --mode check --source ideas
pnpm market:sync --mode publish --source themes
pnpm market:history
pnpm market:rollback --revision "$REVISION"
```

Check and publish accept an optional `--idempotency-key`. A command exits with 0 for a passing run, 2 for a partial result and 1 on failure. Read the reported issue codes, relative files and JSON Pointers. Only the local `public/registry/v1/` directory is served as the trusted registry. Keys, journals, private reports and credentials stay outside it. A single-source run keeps the other active categories. Rollback takes a full revision from the history list and reapplies current governance.

For fixed inputs, set `HH_MARKET_CONFIG` or pass `--config` to the sync CLI. Supply a source array or an object with optional `sources`, `offline`, a `sourceRoot` path, `sourcePaths` and `sourceRefs` maps keyed by source ID, a `governanceRepo` path and a loopback `registryUrl` for isolated registry testing. The optional `sourceRefs` values are exact Git commits, full refs or short branch names. Explicit `sourcePaths` select local Git per source. `--offline` or `HH_MARKET_OFFLINE=1` selects local Git for all sources under `sourceRoot` or `HH_MARKET_SOURCES`. Without overrides each run resolves the configured refs to immutable commits. The [fixture pins](../contracts/v1/fixtures/commits.json) refer to the original pre-move histories and remain unchanged. Pin the consolidated commit for new runs. The live demo uses a separate signing root.

For optional native integration, build the isolated client using its own documented platform prerequisites and `pnpm exec node apps/desktop/market/demo.mjs build` in the dedicated client checkout. Add `client` with an absolute `launcher` path to that checkout's `apps/desktop/market/demo.mjs` and its full `commit` in the external configuration. The launcher checks the checkout and script, passes the generated client trust file and waits for healthy registration. Without this explicit configuration the market starts without launching any native application. The trust file uses `registryRoot`, `registryId`, `keyId`, `publicKeyFile`, `minimumSequence`, `npmRegistry` and `certificate`.

## Offline tests

The Git regression tests need histories and plugin tags. Use the sibling `hh-market-catalog` checkout or set `HH_MARKET_SOURCES` to its parent. To prepare fixtures once on a connected development machine, run the following from the platform root.

```sh
export HH_MARKET_SOURCES="$(mktemp -d)"
git clone https://github.com/JustFeng/hh-market-catalog.git "$HH_MARKET_SOURCES/hh-market-catalog"
pnpm market:index --check
pnpm test
```

The tests explicitly select local repositories or isolated loopback servers. Scheduled sync and deployment do not need these fixtures.

## Read-only automation

The PR workflow validates the checkout and sources without a signing secret. The scheduled workflow runs at minute 17 of each UTC hour. Manual dispatch selects one or all sources. A `market-source` repository dispatch must have exactly `repo`, `repositoryId` and `ref` in its payload matching the numeric catalog ID returned by GitHub and the configured [repository and ref](../config/sources.json). These workflows only check inputs and never upload, publish or deploy the generated data.
