# hi harness market

The platform builds one signed catalog from [JustFeng/hh-market-catalog](https://github.com/JustFeng/hh-market-catalog). Browse ideas, themes, plugins and pets on the web. In a compatible hi harness app, search ideas, themes and plugins or open a pet from its web page.

[Run the local demo](#run-the-local-demo) | [Search and try the markets](#search-and-try-the-markets) | [Manage the catalog](#manage-the-catalog) | **[Deploy to production](deploy/DEPLOYMENT.md)**

## Sync directly from GitHub

Only the platform checkout is needed for GitHub sync. The four [category mappings](config/sources.json) share one repository and one resolved `main` commit per run. Each directory has its own v1 `index.json`. Changed entries are fetched from that commit. To work locally before publishing to GitHub, put `hh-market-catalog` next to this checkout, export `HH_MARKET_OFFLINE=1` and run `pnpm market:index --check` after installing dependencies.

```sh
pnpm install --frozen-lockfile
pnpm market:sync --mode check
pnpm market:sync --mode publish
```

Inspect `sources[]` in the CLI JSON or Admin run report for the repository, ref, resolved commit, transport and exact index URL. Set `HH_MARKET_CONFIG` for both Admin and cron, or pass a file for one run with `pnpm market:sync --config /etc/market/sources.json --source ideas --mode check`. Use a private `HH_MARKET_HOME` outside the checkout. The [deployment guide](deploy/DEPLOYMENT.md#sources) covers HTTPS mirrors, index generation and optional `--offline` use with existing local Git repositories.

## What to review

| Catalog directory | Web category | In-app discovery | Example outcome |
| --- | --- | --- | --- |
| [Ideas](https://github.com/JustFeng/hh-market-catalog/tree/main/ideas) | `/market/ideas/` | Ideas > Idea market | Open a registered form or prepare a draft for review. |
| [Themes](https://github.com/JustFeng/hh-market-catalog/tree/main/themes) | `/market/themes/` | Settings > Appearance > Theme market | Compare Light and Dark, then import and apply a theme. |
| [Plugins](https://github.com/JustFeng/hh-market-catalog/tree/main/plugins) | `/market/plugins/` | Settings > Plugins > Plugin market | Review permissions and install a specific npm build. |
| [Pets](https://github.com/JustFeng/hh-market-catalog/tree/main/pets) | `/market/pets/` | Web discovery only | Play an animation and import a verified ZIP. |

**Review the sample catalog.** With no overrides, expect six web entries (two ideas, two themes, one plugin and one pet) and five searchable entries in the app. A pet link should still open a preview. Opening a preview leaves the user's chat, installed packages and settings unchanged.

### How the pieces fit

1. The [sync engine](core/README.md) pins the [catalog](config/sources.json) to one commit, validates items against the [policy](config/policy.json) and applies the independent `governance` branch. It builds one index per category. An Ed25519 signature on `current.json` binds the revision and manifest digest. The manifest binds the indexes and visibility records to the same snapshot.
2. One [portal service](web/README.md) supports two modes. **Hub** provides a shared directory and cross-category search. **Multi-home** gives each market its own homepage, previews and search. Serve all four on one origin or split them across domains using [routes](config/routes.json).
3. A small [Admin API](admin/README.md) on a separate HTTPS hostname queues syncs and writes Git overrides. The portal serves static files and forwards only anonymous `POST /api/v1/stats/events` requests to the reporting handler. SQLite stores daily counts by item and version. Browsing still works if reporting is unavailable.

## Run the local demo

Use Node.js 22.19.0 or later, pnpm 10.32.1, Git and OpenSSL. See the [setup guide](tools/README.md) for local certificate trust and optional client pairing.

Start at the platform root in an interactive shell without inherited market or Admin overrides. These commands isolate keys, credentials and statistics. Use a separate platform checkout for the demo because Admin updates its local `governance` branch. Keep the same shell until shutdown.

```sh
pnpm install --frozen-lockfile
umask 077
HH_MARKET_HOME=$(mktemp -d)
export HH_MARKET_HOME
export XDG_CONFIG_HOME="$HH_MARKET_HOME/config"
pnpm demo:prepare
pnpm admin:token init
pnpm market:sync --mode check &&
pnpm demo:start
```

Save the token when it appears. Initialize it once per new credential directory. After the check passes, `pnpm demo:start` publishes locally and prints the site URLs, `adminUrl` and certificate path. Trust the certificate only in an isolated test client. Desktop pairing is optional.

Run one command at a time to compare the same catalog in different layouts, then stop it.

```sh
pnpm demo:start --mode multi-home --layout unified
pnpm demo:start --mode multi-home --layout split
pnpm demo:start --mode hub --layout unified
pnpm demo:stop
```

For a persistent deployment, follow the **[production deployment guide](deploy/DEPLOYMENT.md)**. It covers key pinning, scheduled publication, static release builds, HTTPS routing, service supervision, backup and rollback. The bundled GitHub workflows validate inputs only.

## Search and try the markets

**On the web**, open `/market/` for English or `/zh/market/` for Simplified Chinese. Use the header controls to switch language and Light or Dark appearance. In the hub, search all enabled markets or select a category to narrow the results. In multi-home, the default single-origin home opens Ideas. Use the header switcher to change categories.

- Search matches both languages' titles and summaries, authors and tags. Try `reading` with the **Learning** tag. Filter by macOS, Windows or Linux. Items without OS restrictions remain visible.
- Sort by **Featured** for pinned items first, **Recently updated** for newest changes or **Name** for localized alphabetical order. A split site forwards language and theme across origins and leaves search terms and filters behind.
- Search and sort the complete catalog, then use **Items per page**, **Previous** and **Next**. The URL retains filters and page position when you open a detail and return. For example, try `/market/?page=2&pageSize=3`.
- Choose **Import in hi harness** on a card or detail. The app receives the item ID and this site's signed catalog pointer through `hiharness://market/import`. If the app does not open, copy the link or follow the manual instructions in the detail. Older clients can use **Open in hi harness** there. Expired catalogs and view-only items disable these actions.

**In the app**, sign in to a Runtime configured to trust the registry. Open a market from the table above to fetch its verified index. Use **Refresh market** to fetch it again. Search runs locally over titles and summaries in the current language and the card's tags. Select **Preview** and check the target before confirming. If the catalog or target changed, choose **Refresh preview** and review it again.

### Ideas

- **Reading notes** is a bilingual draft. Choose a language and **Copy draft** on the web, then paste it into a new chat. In the app, select the language in the preview and choose **Fill Main Chat draft**. If a draft already exists, use **Copy text** or **Keep draft**. Review and send the message yourself.
- **Weekly report** references a registered idea. Choose **Open idea** in the app to review its form and select sources. On the web, **Copy reference** gives the plugin and idea IDs for lookup. The selected assistant must provide that idea.

### Themes

Open **Sea glass** or **Sprout sky** and compare the Light and Dark samples side by side. In the app preview, choose **Import**, then **Apply** when the matching theme is available but inactive. Check the selected theme under **Settings > Appearance**.

For manual import, use **Download JSON** for Sea glass or **Download ZIP** for Sprout sky, which includes artwork. In **Settings > Appearance > Themes**, choose **Import** and select the downloaded file. Keep the ZIP intact.

### Plugins

Search for **Runtime clock**. Review the package, exact version, target Runtime, assistant, platform, permissions and build evidence. The sample requests `http:register`. In the app choose **Install plugin**. If prompted, review each additional permission before selecting **Grant permissions and install**. Check for **Verified market receipt** after installation.

The [release lock](https://github.com/JustFeng/hh-market-catalog/blob/main/plugins/items/demo-clock/release.lock.json) pins the Git tag and code commit, npm name, exact version and SHA-512 Subresource Integrity (SRI) value. Remote sync verifies the GitHub tag target, compares every archive member with its indexed package file and verifies the SRI of the npm archive against registry metadata, the lock and [independent approval](config/releases.json). Digest-only entries are view-only. The [release workflow](deploy/DEPLOYMENT.md#verify-plugin-releases) explains how to review new builds.

**Copy command** copies an exact-version command such as `hh install @justfeng/hh-demo-clock@1.2.3`. Use it in Main Chat only with a trusted Runtime configured for that package registry. The sample archive is for the isolated demo. A manual command follows the Runtime's npm install path. Use the market preview for the signed selection and receipt checks.

### Pets

**Copyright and distribution.** Keep pet artwork in the [pet directory](https://github.com/JustFeng/hh-market-catalog/tree/main/pets) and publish only assets cleared for distribution. The portal hosts the previews and packages. The app excludes pets from its built-in market lists and search. Check the [sample license](https://github.com/JustFeng/hh-market-catalog/blob/main/pets/LICENSE) before reusing its artwork.

Find **Hi, the sprout** on the web. Choose **Play greeting** or **Show next frame** with reduced motion. Select **Import in hi harness** to open this sample preview, then **Import** and **Apply** when available.

```text
hiharness://market/import?kind=pet&id=pet%2Fpets%2Fdemo-pet&source=https%3A%2F%2Fmarket.example.org%2Fregistry%2Fv1%2Fcurrent.json
```

Alternatively, choose **Download ZIP**, open **Settings > Pet** in the app, choose **Import pet ZIP file** and select the imported pet in **My pets**.

To take the listing down, use **Withdraw** in Admin or set `visibility` to `withdrawn` in `overrides/pet/pets/demo-pet.json` on the `governance` branch and republish. Verify that the public listing disappears and the old market link can no longer import it. Previously downloaded files remain on users' devices.

## Manage the catalog

Use the token from `pnpm admin:token init` to sign in at `/admin/login/` or `/zh/admin/login/` on the dedicated Admin origin. Use `pnpm admin:token rotate` in the same credential environment to replace a file-backed token and invalidate sessions.

1. **Sync Runs.** Each [sync](deploy/DEPLOYMENT.md#scheduled-publishing-on-the-host) resolves the configured sources directly. Select one source or **All sources**, choose **Run check** for a dry run, and review the counts and issues. Choose **Sync & publish**, then **Refresh** to verify the run result and revision. A partial publish can already have changed the pointer.
2. **Item Governance.** Find an item by ID, choose **Manage**, select an action and supply a short reason safe for public Git history. **Pin** uses a positive rank, with lower values first. **Hide** removes a listing but preserves direct links. **Withdraw** blocks new market access. **Restore** requests listing again. Select **Confirm** to commit the override and queue publication.
3. **Verify publication.** The demo refreshes the portal automatically. In production, [rebuild the static release](deploy/DEPLOYMENT.md#build-a-complete-static-release) after each publication. Check the public pointer and item page against the active revision. Admin writes one file per change on the local `governance` branch and never pushes it automatically. Keep that branch separate from `main`.
4. **Download & Version Stats.** Filter by category, exact item ID and inclusive UTC dates, then choose **Apply**. Try `pet/pets/demo-pet` after downloading its ZIP. Each [SQLite row](contracts/v1/stats.sqlite.sql) separates downloads, installs and updates by day and literal version. The portal reports a download after verifying the full file. Previews, clipboard copies and app links do not count. Install and update counts require a client to [report completed actions](contracts/v1/stats.schema.json).

## Verify the integration

The app uses the authenticated [Gateway bridge](contracts/v1/bridge.openapi.json). The public portal and Admin service do not host these endpoints.

- `GET /v1/market/catalog?registry=demo` returns the three searchable categories. Add `&kind=idea`, `&kind=theme` or `&kind=plugin` for one category. Explicit `kind=pet` returns 400.
- `POST /v1/market/resolve` checks [direct preview links](contracts/v1/links.json) for all four kinds. The app resolves the item again before confirming a change.
- `POST /v1/market/archive` and `POST /v1/market/plugin-install` bind requests to the preview's revision and detail digest. A 409 requires a fresh preview.

Run `pnpm check` after installation for type checking, schema and API validation, signed fixtures, app links, catalog boundaries, SQLite counts and website asset checks. With the [offline catalog checkout](tools/README.md#offline-tests) available, run `pnpm test` for the core, portal, Admin and HTTPS integration suites. Run `pnpm test:browser` with Chrome installed. The standalone `pnpm web:build` uses fixed-clock fixtures in `web/dist/` unless configured for a live registry.

See the [protocol notes](contracts/v1/README.md), [test vectors](contracts/v1/fixtures/vectors.json), [fixture commits](contracts/v1/fixtures/commits.json), [website notices](web/assets/NOTICE.md) and [illustration credits](web/assets/ASSETS.md).
