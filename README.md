# hi harness market

This repository builds a bilingual market from four independent Git sources. The [sync engine](core/README.md) verifies the inputs and signs local snapshots. The [portal](web/README.md) and [administration console](admin/README.md) share the catalog and use separate HTTPS origins. GitHub workflows have read-only permissions and run validation only.

See the [deployment guide](deploy/DEPLOYMENT.md) to publish, serve and operate the marketplace.

## Run the local demo

Follow the [setup guide](tools/README.md) to clone the four source repositories beside this checkout, configure certificate trust and select an isolated state directory. From the platform root, run these commands in an interactive terminal.

```sh
pnpm install --frozen-lockfile
pnpm demo:prepare
pnpm admin:token init
pnpm market:sync --mode check
pnpm demo:start
```

Save the token when it appears. Run the initializer only once. The launcher publishes locally and returns the portal and admin URLs. Run `pnpm demo:start --mode multi-home --layout split` to switch to four category sites on the same service. Return with `pnpm demo:start --mode hub --layout unified` and shut down with `pnpm demo:stop`. The demo never pushes governance changes.

## Check the contract

Use Node.js 22.19 or later and pnpm 10.32.1. The reference check used Node.js 22.23.2.

```sh
pnpm install --frozen-lockfile
pnpm check
```

The check type-checks the project, validates eight JSON Schemas and both OpenAPI documents, walks both signed snapshots, exercises app links and in-app catalog boundaries, tests daily statistics in an in-memory SQLite database and verifies the website assets. It runs offline after installation. See the [protocol notes](contracts/v1/README.md) and [test inputs](contracts/v1/fixtures/vectors.json). The clock and trust root in the fixtures are for tests only.

With the four checkouts in place, run `pnpm test` to exercise the sync engine, portal, administration and integrated HTTPS services. Use `pnpm test:browser` with Chrome installed. The standalone `pnpm web:build` command produces a fixture site in `web/dist/`.

## Discovery and reporting

The web market lists ideas, pets, themes and plugins. The in-app catalog lists ideas, themes and plugins. All four use `hiharness://market/open` for user-initiated previews. Pets remain available through web links and manual import.

The [statistics contract](contracts/v1/stats.schema.json) defines anonymous event reports and administrator-only summaries. [SQLite](contracts/v1/stats.sqlite.sql) stores daily totals per item and version. Keep the database outside the repository and static site.

## Integration points

- [Sources](config/sources.json) lists approved Git roots and adapters. Resolve each ref to a commit before use. [Fixture pins](contracts/v1/fixtures/commits.json) record the exact source inputs used here.
- [Routes](config/routes.json) starts with four local categories. Use English at `/market/` and Simplified Chinese at `/zh/market/`. Append `{sourceId}/{slug}/` to each category base. For a split site, explicitly allow external HTTPS origins and forward only language and theme across sites.
- [Policy](config/policy.json) describes the local demo target. The server, signing material, deployment trust configuration and run reports belong outside the public content tree. Keep the registry and administration origins separate.
- The independent `governance` branch contains only `overrides/`. Fetch this branch separately. Update one `overrides/{kind}/{sourceId}/{slug}.json` via compare-and-swap. The governance history is public. Use only redacted reasons. Do not merge governance into the application branch.
- [Website assets](web/assets/NOTICE.md) are pinned and attributed. The [portal illustrations](web/assets/ASSETS.md) are bundled with the site. Verification uses isolated state and needs no live administrator credentials.

The demonstration clock is a self-contained npm archive for local testing. Use only the matching release bytes from the configured plugin repository and the exact integrity in its release lock. An installable production package requires its own review and trust policy.
