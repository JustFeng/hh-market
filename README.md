# hi harness market

This private workspace freezes the v1 market protocol and provides signed local test data. It contains no running service, deployment workflow or publishing credentials.

## Check the contract

Use Node.js 22.19 or later and pnpm 10.32.1. The reference check used Node.js 22.23.2.

```sh
pnpm install --frozen-lockfile
pnpm check
```

The check type-checks the project, validates the seven JSON Schemas and both OpenAPI documents, walks both signed snapshots, exercises link and failure cases and verifies the website assets. It runs offline after installation. See the [protocol notes](contracts/v1/README.md) and [test inputs](contracts/v1/fixtures/vectors.json). The clock and trust root in the fixtures are for tests only.

## Integration points

- [Sources](config/sources.json) lists approved Git roots and adapters. Resolve each ref to a commit before use. [Fixture pins](contracts/v1/fixtures/commits.json) record the exact source inputs used here.
- [Routes](config/routes.json) starts with four local categories. Use English at `/market/` and Simplified Chinese at `/zh/market/`. Append `{sourceId}/{slug}/` to each category base. For a split site, explicitly allow external HTTPS origins and forward only language and theme across sites.
- [Policy](config/policy.json) describes the local demo target. The server, signing material, deployment trust configuration and run reports belong outside the public content tree. Keep the registry and administration origins separate.
- The independent `governance` branch contains only `overrides/`. Fetch this branch separately. Update one `overrides/{kind}/{sourceId}/{slug}.json` via compare-and-swap. Do not merge governance into the application branch.
- [Website assets](web/assets/NOTICE.md) are pinned and attributed. The web, admin, core, demo and independent QA directories reserve their future locations. No administration token or live runtime configuration is needed to run these checks.

The demonstration clock is a private, self-contained npm archive. Use only the matching release bytes from the configured plugin repository and the exact integrity in its release lock. An installable production package requires its own review and trust policy.
