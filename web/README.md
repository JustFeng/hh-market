# Market portal

The portal is a static site built from a published v1 registry. It shares a browser shell with administration. There are no runtime package dependencies, source repository reads, or requests to a desktop service.

## Start with the signed fixtures

Run from the repository root with Node.js 22.19 or newer. The default build uses the [test key and fixed clock](../contracts/v1/fixtures/vectors.json) only for the bundled fixture registry.

```sh
pnpm install --frozen-lockfile
node web/build.mjs
python3 -m http.server 8000 --directory web/dist
```

Use a loopback address on port 8000 for local testing. The example server exposes only the generated directory and has no statistics endpoint. For a deployment use HTTPS. Open `/market/` or `/zh/market/`. The builder emits an index document for each home and every listed, hidden or withdrawn item. No rewrite rule is required. Use a browser with Web Crypto and streaming decompression.

## Configure a deployment

| Variable | Default | Behavior |
| --- | --- | --- |
| `PORTAL_MODE` | `hub` | The hub shows a searchable directory and illustrated category links with published totals. In `multi-home`, each site has a dedicated introduction and previews. The root shows the first enabled category. |
| `SHOW_CROSS_NAV` | `true` | Set to `false` to hide the hub category links or the standalone header switcher. Direct routes remain available. |
| `ENABLED_MARKETS` | From the routes file | Comma-separated subset of `idea,pet,theme,plugin`. Only those indexes, details and referenced objects are mirrored. |
| `PORTAL_ROUTES` | `config/routes.json` | Path to a deployment-specific routes file. `basePath` mounts the site under a directory. Use root-relative category paths without that prefix. |

```sh
PORTAL_MODE=multi-home node web/build.mjs
PORTAL_MODE=multi-home ENABLED_MARKETS=pet SHOW_CROSS_NAV=false node web/build.mjs
```

With the default routes, standalone sites also serve `/ideas/`, `/pets/`, `/themes/` and `/plugins/` in English and under `/zh/` in Simplified Chinese. Existing `/market/` links remain canonical. Custom category paths follow the deployment configuration.

The hub reads only indexes and thumbnails. Standalone cards load verified details near the viewport. Pet greetings and theme samples use the same verified packages as the detail page. Reduced motion keeps the hero and pet cards still. The detail page still allows stepping through frames. Preview traffic and copying a prompt never report a download.

For a hybrid deployment, use a routes file such as the following. On the other site, enable only its own category and allow the primary site's origin. Omit disabled routes to hide them. Remote routes must be HTTPS and belong to the explicit origin list. Locale and the active theme cross sites. Search terms, filters and arbitrary parameters stay on the originating site.

```json
{
  "enabledMarkets": ["idea", "theme", "plugin"],
  "basePath": "/",
  "allowedOrigins": ["https://market.example.org"],
  "routes": {
    "idea": { "base": "/market/ideas/" },
    "pet": { "base": "https://market.example.org/market/pets/" },
    "theme": { "base": "/market/themes/" },
    "plugin": { "base": "/market/plugins/" }
  }
}
```

For live data, set `REGISTRY_ROOT` to a local published `registry/v1` directory. Supply the trusted `REGISTRY_ID`, `REGISTRY_KEY_ID`, `REGISTRY_PUBLIC_KEY` (a path to an Ed25519 public PEM) and `REGISTRY_MIN_SEQUENCE` (the last trusted positive sequence). Keep this trust configuration outside the document root. Build again for each signed publication, including renewals and governance changes. The builder validates signatures, time, sequence, schemas, identity and byte digests in staging before replacing its output. The last build marker prevents a sequence decrease within one output directory. Deploy the successful build as a unit and revalidate HTML and the pointer on each new visit. The browser binds fetches to that build and loads details on demand. An invalid publication cannot replace a working build.

For a service launcher, import the named `build` from `web/build.mjs`. `build({ env: process.env, out })` returns `{ out, site, pages, catalog }`. Use a dedicated output directory that does not already exist or was previously created by the portal. Keep the shared manifest and governance files intact on split deployments.

Route anonymous `POST /api/v1/stats/events` to the public reporting handler. A click on a download action reports one `download` only after complete byte verification. Previews, clipboard actions and app links have no matching click event in [v1](../contracts/v1/README.md). Reporting omits credentials and referrers and does not retry. The app validates its own installation requests. Browser tests never claim a native launch or installation.

## Search, page and import

The hub and category pages apply bilingual search, filters and sort before slicing the results. Use `?q=Community&page=2&pageSize=2`. Pages start at 1, with 12 cards by default and up to 100 per page. A changed filter, page size or category starts at the first page. The browser keeps the complete verified index for search and renders only the current page.

The demo also exposes `GET /api/v1/catalog`. Use `kind` (idea, pet, theme or plugin), `q`, `tag`, `platform`, `sort`, `locale`, `page` and `pageSize`. It returns `{items,page,pageSize,total}` for the published site, excluding hidden and withdrawn records. An out-of-range page has no items. Invalid page numbers, sizes or unavailable categories return 400. Node hosts can mount the `catalog` request handler returned by `build()` on this route and replace it with each build. A static host needs no API for browsing.

**Import in hi harness** builds `hiharness://market/import` from the signed card's kind, full ID and the site's own `<basePath>registry/v1/current.json` URL. The button shows copy and manual options on click because the browser cannot confirm protocol handling. On a clipboard error, select the displayed URL. Details retain the original `/open` action for older clients. Verify the pointer and review the current item in the receiving app before applying changes.

## Reuse the shell

Serve the `shell` and `assets` directories as siblings. Include the pre-paint script synchronously before CSS. The script checks the explicit theme parameter, the saved `hi-harness-theme` preference and the system setting in that order.

```html
<script src="/shell/theme.js"></script>
<link rel="stylesheet" href="/shell/tokens.css">
<div id="shell"></div>
<script type="module">
  import { mountShell } from '/shell/index.js'
  const dispose = mountShell(document.querySelector('#shell'), {
    locale: document.documentElement.lang,
    theme: document.documentElement.dataset.theme,
    section: 'admin',
    onLocale: locale => renderLocale(locale),
    onTheme: theme => renderTheme(theme),
  })
</script>
```

The example callbacks belong to the host. The named ESM export accepts `en` or `zh-CN`, `light` or `dark`, and `portal` or `admin`. It updates the document language and theme, and calls each callback with the new value. The host owns navigation, translations and forms. Call `dispose()` on unmount to release listeners and remove just the masthead. The stylesheet preserves the six shared site tokens and the `.hh-wrap` container and adds the Radix Slate and Blue scales. Preserve the [asset notices](assets/ASSETS.md).

## Verify

```sh
pnpm check
node --test web/test/*.test.mjs
node --test web/test/browser.mjs
```

The last command uses Chrome and an existing Playwright Core installation. Set `PLAYWRIGHT_MODULE` to its absolute ESM entry file when installed separately. Set `CHROME_CHANNEL` to select a different installed Chrome channel. The tests intercept a reserved origin to serve built files and simulate reporting failures. No live service or app is required.
