export const kinds = ['idea', 'pet', 'theme', 'plugin']
export const identifier = /^[a-z][a-z0-9-]{0,63}$/
const directory = /^\/(?:[a-zA-Z0-9_-]+\/)*$/

export function routesFor(config, env = {}) {
  const mode = env.PORTAL_MODE ?? config.portalMode ?? 'hub'
  const show = env.SHOW_CROSS_NAV ?? String(config.showCrossNav ?? true)
  const enabled = env.ENABLED_MARKETS?.split(',').map(k => k.trim()) ?? config.enabledMarkets
  const { basePath = '/', allowedOrigins = [] } = config
  if (!['hub', 'multi-home'].includes(mode) || !['true', 'false'].includes(show) ||
      !Array.isArray(allowedOrigins) || !Array.isArray(enabled) || !enabled.length || new Set(enabled).size !== enabled.length ||
      enabled.some(k => !kinds.includes(k)) || !directory.test(basePath)) {
    throw new Error('Invalid portal settings')
  }
  const routes = {}
  for (const kind of kinds) {
    const base = config.routes[kind]?.base
    if (enabled.includes(kind)) {
      if (!directory.test(base) || base === '/' || base === '/market/' ||
          /^\/(zh|assets|shell|portal|locales|registry)\//.test(base)) {
        throw new Error('Expected a local route for ' + kind)
      }
      routes[kind] = base
    } else if (base && !directory.test(base)) {
      const url = new URL(base)
      if (url.protocol !== 'https:' || !allowedOrigins.includes(url.origin) ||
          !directory.test(url.pathname) || base !== url.origin + url.pathname ||
          url.pathname.startsWith('/zh/')) {
        throw new Error('Untrusted route for ' + kind)
      }
      routes[kind] = base
    }
  }
  const bases = Object.values(routes)
  if (bases.some((a, i) => bases.some((b, j) => i !== j && a.startsWith(b)))) {
    throw new Error('Conflicting market routes')
  }
  return { mode, crossNav: show === 'true', enabled, routes, basePath }
}

export function hrefFor(site, { kind, id, locale, theme, search }) {
  const route = kind ? site.routes[kind] : '/market/'
  if (!route) throw new Error('Market is not configured')
  const external = !route.startsWith('/')
  const base = external ? new URL(route) : null
  const prefix = external ? base.origin + '/' : site.basePath
  const path = (base?.pathname ?? route).slice(1)
  const language = locale === 'zh-CN' ? 'zh/' : ''
  const params = new URLSearchParams()
  if (!external) {
    const query = new URLSearchParams(search)
    for (const key of ['q', 'tag', 'sort', 'platform', 'page', 'pageSize']) {
      if (query.get(key)) params.set(key, query.get(key))
    }
    theme = query.get('theme')
  }
  if (['dark', 'light'].includes(theme)) params.set('theme', theme)
  let suffix = ''
  if (id) {
    const [type, source, slug, ...extra] = id.split('/')
    if (type !== kind || !source || !slug || !identifier.test(source) ||
        !identifier.test(slug) || extra.length) throw new Error('Invalid item')
    suffix = source + '/' + slug + '/'
  }
  return prefix + language + path + suffix + (params.size ? '?' + params : '')
}

export function parseRoute(site, pathname) {
  if (!pathname.startsWith(site.basePath)) return null
  const relative = pathname.slice(site.basePath.length)
  const locale = relative.startsWith('zh/') ? 'zh-CN' : 'en'
  const path = '/' + relative.replace(/^zh\//, '')
  if (path === '/market/') {
    const kind = site.mode === 'multi-home' ? site.enabled[0] : null
    return { locale, kind, home: true }
  }
  for (const kind of site.enabled) {
    const base = site.routes[kind]
    if (path === base) return { locale, kind }
    if (!path.startsWith(base)) continue
    const parts = path.slice(base.length).split('/')
    if (parts.length === 3 && !parts[2] && parts.slice(0, 2).every(v => identifier.test(v))) {
      return { locale, kind, id: [kind, ...parts.slice(0, 2)].join('/') }
    }
  }
  if (site.mode === 'multi-home') {
    const kind = site.enabled.find(k => path === '/' + k + 's/' && site.routes[k] === '/market' + path)
    if (kind) return { locale, kind }
  }
  return null
}

// The catalog is always the pointer served by this site, never a query or item URL.
export function importLink(kind, id, origin, basePath = '/') {
  const parts = typeof id === 'string' ? id.split('/') : []
  if (!kinds.includes(kind) || parts.length !== 3 || parts[0] !== kind ||
      !parts.slice(1).every(part => identifier.test(part))) throw new Error('Invalid market item')
  const site = new URL(origin)
  if (!['https:', 'http:'].includes(site.protocol) || site.origin !== origin ||
      typeof basePath !== 'string' || !directory.test(basePath)) throw new Error('Invalid market origin')
  const source = new URL(basePath + 'registry/v1/current.json', site).href
  return 'hiharness://market/import?' + new URLSearchParams({ kind, id, source })
}

export function appLink(registry, { kind, source, slug, version }) {
  const pattern = kind === 'pet' ? /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
    : kind === 'plugin' ? /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
    : /^\d+\.\d+\.\d+$/
  if (!kinds.includes(kind) || ![registry, source?.sourceId, slug].every(v => typeof v === 'string' && identifier.test(v)) ||
      typeof version !== 'string' || !pattern.test(version)) throw new Error('Invalid market reference')
  const url = 'hiharness://market/open?' + new URLSearchParams({
    v: '1', registry, kind, source: source.sourceId, slug, version,
  })
  if (url.length > 2048) throw new Error('Market reference is too long')
  return url
}
