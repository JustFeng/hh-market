# Market administration

This module provides a single-instance HTTPS console, session API, Git governance writer and anonymous counters. It consumes the [v1 API](../contracts/v1/admin.openapi.json), [statistics contract](../contracts/v1/stats.schema.json) and [SQLite schema](../contracts/v1/stats.sqlite.sql). It never writes registry files.

## Credentials

Run from the platform root with Node.js 22.19 or later. Use a private interactive terminal. The initializer prints the new token once and refuses to overwrite an existing file.

```sh
node --experimental-strip-types admin/cli/token.ts init
node --experimental-strip-types admin/cli/token.ts rotate
```

The root package script for `pnpm admin:token init` and `pnpm admin:token rotate` is `"admin:token": "node --experimental-strip-types admin/cli/token.ts"`. The standalone commands above also work before integration of the root scripts.

The default directory is `$XDG_CONFIG_HOME/hh-market` or `$HOME/.config/hh-market`. Keep it outside the repository and all static roots. Use a dedicated directory owned by the service account. Its mode is `0700`. The `0600` file `admin.json` contains only a version and a lowercase SHA-256 digest. The service reloads it for every authorization. Rotation invalidates existing sessions. If a process was interrupted while writing, verify that no rotation is running before removing its stale `admin.pending` file.

Alternatively inject `ADMIN_TOKEN_SHA256` as a lowercase hexadecimal digest through the service environment. It takes precedence over the file. Rotate it in the secret store and restart the process. Do not pass a raw token on the command line. Missing or invalid credentials disable login.

## Standalone smoke test

Supply a development certificate and key trusted by the browser, outside the repository. Set `ADMIN_TLS_CERT` and `ADMIN_TLS_KEY` to their paths and `ADMIN_ORIGIN` to the exact HTTPS origin, including its non-default port, without a trailing slash. The hostname must resolve to the machine's IPv4 loopback interface. Use a dedicated hostname separate from the public portal. Cookies are shared across ports on one host.

Use a new dedicated path outside the repository for `ADMIN_GOVERNANCE_REPO`. Seed the isolated governance branch from the frozen checkout and start the fixture server.

```sh
git init --bare "$ADMIN_GOVERNANCE_REPO"
git -C "$ADMIN_GOVERNANCE_REPO" fetch "$PWD" refs/remotes/origin/governance:refs/heads/governance
node --experimental-strip-types admin/cli/serve.ts
```

Open `/admin/login/` or `/zh/admin/login/`. The fixture adapter reads the six sample records. Governance changes persist in the dedicated Git repository. The fixture adapter reports a failed run with `sync_adapter_unavailable` for new jobs because it has no publisher. It cannot mark a new change effective. Stop with an interrupt. This runner is exclusively for offline testing.

## Service integration

Import `createAdmin` from [api/index.ts](api/index.ts). The service owns its HTTPS listeners and the verified catalog. Pass one shared instance to both listeners.

```ts
const admin = createAdmin({
  origin, reportingOrigins, governanceRepo, core, catalog,
})
const consoleServer = createServer(adminTLS, admin.handle)
const eventServer = createServer(reportingTLS, admin.report)
```

- `origin` is the exact HTTPS admin origin. `reportingOrigins` lists the HTTPS origins that serve the public event endpoint. Mount `admin.report` on the portal's same-origin event route. It exposes only `POST /api/v1/stats/events`. It accepts a missing Origin from native clients and ignores cookies. Do not expose `admin.handle` on a public hostname. Run behind HTTPS and preserve Host and Origin. The limiter uses the socket peer and ignores forwarded addresses. Do not log cookies, headers or request bodies.
- `governanceRepo` points to the same trusted repository the publisher reads, with `refs/heads/governance` initialized. Prefer a dedicated bare repository. The writer uses a temporary index and a conditional ref update. Each commit changes one `overrides/{kind}/{sourceId}/{slug}.json` and records only digests of the operation key and request in its message. Supply a short public reason. There is no automatic remote push. The publisher must read this ref after enqueueing and again before switching the pointer.
- `core` implements [SyncAdapter](api/contracts.ts). Supply `enqueueSync({sourceId?,mode,idempotencyKey})`, `getRun(runId)` and `listRuns({sourceId?,cursor?,limit?})`. Return `{runId}`, a sanitized Run or null, and `{items,nextCursor}` respectively. Persist queue idempotency across restart. Use `ApiError` for known client errors. Unknown exceptions become a generic 503. Retry a failed governance enqueue with the same input, quoted ETag and key so the committed override is reused.
- `catalog.items()` returns managed rows including unpublished and withdrawn entries. Supply `id`, `version`, `visibility`, `pin`, `lastRunId` and optional `review`. The console overlays Git policy and derives the ETag. `catalog.isPublished(id,version)` must check the exact allowed publication. `catalog.active()` optionally returns verified `{revision,governanceCommit,expiresAt}` from the active snapshot or null. The UI keeps changes pending until a successful run, Git head and unexpired active revision agree.
- `sourceIds` defaults to the configured source list. `directory` defaults to the private credential directory. Call `admin.close()` after stopping both listeners to release SQLite. The `stats.sqlite` file contains one row per UTC date, ID and literal version. Summary queries use `id`, inclusive `from` and `to`, `cursor` and `limit`. The category filter `kind` uses the ID prefix. `itemId` is an alias for `id`.
- A browser-ready `web/shell/index.js` or `index.mjs` supplies `mountShell(root,{locale,theme,section,onLocale,onTheme})` with `section` set to `admin`. The service serves `web/shell/tokens.css` when present. The fallback shell and palette allow independent testing.

## Item pagination

The governance tab queries `GET /api/v1/items?kind=idea&sourceId=ideas&q=report&page=1&pageSize=30`. Supplying either paging field adds `page`, `pageSize` and the filtered `total` to the response. Pages start at 1 and allow 1–100 rows. Previous and Next navigate the same filters. Existing `cursor` and `limit` callers retain the original response shape. Runs and statistics keep their own cursors.

## Checks

Install dependencies with `pnpm install --frozen-lockfile`. Run `pnpm check` and `node --experimental-strip-types --test admin/test/*.test.ts`. The tests use Git, Python 3 for an isolated pseudo-terminal, OpenSSL with `-addext`, and temporary HTTPS and SQLite resources.

For either shell, run `node --experimental-strip-types admin/test/browser.mjs` with Chrome installed and Playwright available. Set `PLAYWRIGHT_MODULE` to its installed ES module entry if needed. An optional `ADMIN_SCREEN_DIR` outside the checkout captures the desktop and mobile views. Browser tests use a disposable service and certificate. No deployment credentials are required.
