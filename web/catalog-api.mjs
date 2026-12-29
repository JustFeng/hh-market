import { catalogPage, pageNumber } from './portal/catalog.js'

// Serve only the listed cards of this verified site generation. A split site
// never searches another site's categories, hidden details or admin inventory.
export function catalogHandler(cards, site) {
  const byKind = new Map(site.enabled.map(kind =>
    [kind, cards.filter(card => card.id.startsWith(kind + '/'))]))
  const all = [...byKind.values()].flat()
  return (req, res) => {
    const params = new URL(req.url, 'https://localhost').searchParams
    const kind = params.get('kind')
    const locale = params.get('locale') === 'zh-CN' ? 'zh-CN' : 'en'
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end()
    for (const [key, max] of [['page', Number.MAX_SAFE_INTEGER], ['pageSize', 100]]) {
      if (params.has(key) && !pageNumber(params.get(key), null, max))
        return res.writeHead(400).end(JSON.stringify({ error: 'invalid_' + key }))
    }
    if (kind && !byKind.has(kind)) return res.writeHead(400).end(JSON.stringify({ error: 'invalid_kind' }))
    const result = catalogPage(kind ? byKind.get(kind) : all, params, locale, site.platforms)
    res.end(JSON.stringify(result))
  }
}
