import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { catalogHandler } from './catalog-api.mjs'
import { inputs, readSnapshot } from './snapshot.mjs'
import { hrefFor, parseRoute, routesFor } from './portal/routes.js'

const web = import.meta.dirname
const languages = ['en', 'zh-CN']

function page(site, target, locale) {
  const { basePath } = site
  const en = locale === 'en'
  const href = lang => hrefFor(site, { ...target, locale: lang })
  const config = JSON.stringify(site).replaceAll('<', '\\u003c')
  return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <script src="${basePath}shell/theme.js"></script>
  <title>hi harness · ${en ? 'Market' : '市场'}</title>
  <link rel="icon" href="${basePath}assets/market-${site.mode === 'hub' ? 'hero' : (target.kind ?? site.enabled[0]) + 's'}-hi.png">
  <link rel="alternate" hreflang="en" href="${href('en')}">
  <link rel="alternate" hreflang="zh-CN" href="${href('zh-CN')}">
  <link rel="stylesheet" href="${basePath}shell/tokens.css">
  <link rel="stylesheet" href="${basePath}portal/portal.css">
  <script type="application/json" id="site">${config}</script>
  <script type="module" src="${basePath}portal/index.js"></script>
</head>
<body class="portal">
  <div id="shell"></div>
  <main class="hh-wrap" tabindex="-1">
    <p role="status">${en ? 'Loading market…' : '正在加载市场…'}</p>
  </main>
</body>
</html>
`
}

export function build({ env = process.env, config, trust, out = join(web, 'dist') } = {}) {
  config ??= JSON.parse(readFileSync(env.PORTAL_ROUTES ?? resolve(web, '../config/routes.json')))
  const site = routesFor(config, env)
  const destination = resolve(out)
  mkdirSync(dirname(destination), { recursive: true })
  const staging = mkdtempSync(destination + '-build-')
  const root = join(staging, site.basePath)
  function emit(path, bytes) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes)
  }
  try {
    const { ids, cards, ...publication } = readSnapshot(trust ?? inputs(env), site.enabled, emit)
    Object.assign(site, publication)
    const targets = [
      {}, ...site.enabled.map(kind => ({ kind })),
      ...Array.from(ids, id => ({ id, kind: id.split('/')[0] })),
    ]
    let pages = 0
    for (const target of targets) {
      for (const locale of languages) {
        const path = hrefFor(site, { ...target, locale })
        const match = parseRoute(site, path)
        if (!match || match.id !== target.id) throw new Error('Ambiguous market route')
        const html = page(site, target, locale)
        emit(path.slice(site.basePath.length) + 'index.html', html)
        pages++
        if (target.kind && !target.id && site.mode === 'multi-home' &&
            site.routes[target.kind] === '/market/' + target.kind + 's/') {
          const alias = (locale === 'en' ? '' : 'zh/') + target.kind + 's/'
          if (parseRoute(site, site.basePath + alias)?.kind === target.kind) {
            emit(alias + 'index.html', html)
            pages++
          }
        }
      }
    }
    for (const folder of ['shell', 'portal', 'locales']) {
      cpSync(join(web, folder), join(root, folder), { recursive: true,
        filter: path => !path.endsWith('.gitkeep') })
    }
    const heroes = site.mode === 'hub'
      ? ['hero', ...(site.crossNav ? Object.keys(site.routes).map(k => k + 's') : [])]
      : site.enabled.map(k => k + 's')
    for (const file of ['brand.png', 'favicon.png', 'inter-latin.woff2', 'NOTICE.md', 'ASSETS.md',
      'sources.json', 'LICENSE.txt', 'INTER-LICENSE.txt', ...heroes.map(h => 'market-' + h + '-hi.png')]) {
      emit('assets/' + file, readFileSync(join(web, 'assets', file)))
    }
    const marker = '.market-build'
    const previous = join(destination, marker)
    if (existsSync(destination)) {
      if (!existsSync(previous)) throw new Error('Refusing to replace an unrelated directory')
      const last = JSON.parse(readFileSync(previous))
      if (last.sequence > site.sequence ||
          (last.sequence === site.sequence && last.hash !== site.pointerHash)) {
        throw new Error('Publication rollback')
      }
      rmSync(destination, { recursive: true })
    }
    writeFileSync(join(staging, marker), JSON.stringify({ sequence: site.sequence, hash: site.pointerHash }))
    renameSync(staging, destination)
    return { out: destination, site, pages, catalog: catalogHandler(cards, site) }
  } finally {
    rmSync(staging, { force: true, recursive: true })
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { pages, site } = build()
  console.log(`Built ${pages} pages at ${site.basePath}market/ (${site.mode}, sequence ${site.sequence})`)
}
