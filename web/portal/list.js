import { en, zh } from '../locales/market.js'
import { el, image, button } from './dom.js'

export function compatible(os, platform) {
  if (!platform || !os?.length) return true
  if (os.includes('!' + platform)) return false
  return !os.some(value => !value.startsWith('!')) || os.includes(platform)
}

export function filterCards(cards, params, locale, platforms) {
  const term = params.get('q')?.trim().toLowerCase()
  const sort = params.get('sort')
  const tag = params.get('tag')
  const collator = new Intl.Collator(locale)
  return cards.filter(card => {
    if (tag && !card.tags.includes(tag)) return false
    if (!compatible(platforms[card.id], params.get('platform'))) return false
    return !term || [
      card.author, ...card.tags.flatMap(key => [key, en[key], zh[key]]),
      ...Object.values(card.copy).flatMap(copy => [copy.title, copy.summary]),
    ].some(value => value?.toLowerCase().includes(term))
  }).sort((a, b) => {
    if (sort === 'name') return collator.compare(a.copy[locale].title, b.copy[locale].title)
    if (sort === 'recent') return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    return (a.pin ?? Infinity) - (b.pin ?? Infinity) || 0
  })
}

const icons = {
  idea: 'M9 17c0-3-4-3.5-4-8a7 7 0 1 1 14 0c0 4.5-4 5-4 8H9Zm1 4h4m-2-4v-6m-2-2 2 2 2-2',
  pet: 'M12 11c-3 0-5 3-6 5s0 5 3 4l3-1 3 1c3 1 4-2 3-4s-3-5-6-5ZM4 8a2 2.5 0 1 0 .1 0ZM9 3a2 2.5 0 1 0 .1 0ZM15 3a2 2.5 0 1 0 .1 0ZM20 8a2 2.5 0 1 0 .1 0Z',
  theme: 'M5 3h14v7H5zM19 6h3v7H12v3m-2 0h4v5h-4z',
  plugin: 'M9 3H4v6a3 3 0 1 1 0 6v5h5a3 3 0 1 1 6 0h5v-5a3 3 0 1 0 0-6V3h-5a3 3 0 1 1-6 0Z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
}
function icon(name) {
  const node = el('span', { class: 'icon', 'aria-hidden': true })
  node.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="${icons[name]}"/></svg>`
  return node
}

function cardLink(card, ctx) {
  const { t, locale, href } = ctx
  const kind = card.id.split('/')[0]
  const copy = card.copy[locale]
  return el('a', { class: 'card', href: href(kind, card.id), 'data-focus': card.id, 'data-route': true },
    el('div', { class: 'card-head' },
      el('span', { class: 'thumb' }, card.thumbnail ? image(card.thumbnail, '', ctx) : icon(kind)),
      el('span', {}, t[kind]), card.availability === 'view-only' && el('span', { class: 'badge' }, t.viewOnly),
      icon('arrow')),
    el('h2', {}, copy.title), el('p', {}, copy.summary),
    el('div', { class: 'byline' }, el('span', {}, card.author), el('span', {}, card.version)))
}

export function marketNav({ site, kind, t, href }) {
  const hub = site.mode === 'hub'
  const choices = Object.keys(site.routes)
  if (!site.crossNav || choices.length < 2) return null
  if (hub) choices.unshift(null)
  return el('nav', { class: 'markets', 'aria-label': t.markets },
    ...choices.map(k => {
      const local = !k || site.enabled.includes(k)
      return el('a', { href: href(k), 'data-route': local,
        'data-kind': k ?? 'all', 'aria-current': k === kind ? 'page' : null,
        rel: local ? null : 'noreferrer' }, t[k ?? 'all'], local ? '' : ' ↗')
    }))
}

export function listView(cards, ctx) {
  const { site, t, kind, locale, signal, refreshLinks } = ctx
  const hero = site.mode === 'multi-home' ? kind + 's' : 'hero'
  const params = new URLSearchParams(location.search)
  const search = el('input', { type: 'search', name: 'q', placeholder: t.search,
    'aria-label': t.search, value: params.get('q') ?? '' })
  function select(name, label, values) {
    const field = el('select', { name, 'aria-label': label },
      ...values.map(([value, title]) => el('option', { value }, title)))
    if (values.some(([key]) => key === params.get(name))) field.value = params.get(name)
    return field
  }
  const tags = new Set(cards.flatMap(card => card.tags))
  if (params.get('tag')) tags.add(params.get('tag'))
  const tag = select('tag', t.tags, [['', t.tags], ...[...tags].map(key => [key, Object.hasOwn(t, key) ? t[key] : key])])
  const sort = select('sort', t.sort, [['featured', t.featured], ['recent', t.recent], ['name', t.name]])
  const platform = select('platform', t.platform,
    [['', t.platform], ['darwin', 'macOS'], ['win32', 'Windows'], ['linux', 'Linux']])
  const filters = el('div', { class: 'filters', role: 'search' },
    el('label', { class: 'search' }, icon('search'), search), platform, tag, sort)
  const grid = el('div', { class: 'cards' })
  const count = el('p', { class: 'count', role: 'status' })
  const empty = el('section', { class: 'empty' }, el('h2', {}, t.empty), el('p', {}, t.emptyHint),
    button(t.reset, () => {
      search.value = tag.value = platform.value = ''
      sort.value = 'featured'
      update()
      search.focus()
    }))
  const rendered = new Map()
  function results() {
    const matches = filterCards(cards, params, locale, site.platforms)
    count.textContent = new Intl.NumberFormat(locale).format(matches.length) + ' ' +
      (matches.length === 1 ? t.result : t.results)
    empty.hidden = matches.length > 0
    grid.replaceChildren(...matches.map(card => {
      if (!rendered.has(card)) rendered.set(card, cardLink(card, ctx))
      const link = rendered.get(card)
      link.href = ctx.href(card.id.split('/')[0], card.id)
      return link
    }))
  }
  function update() {
    for (const field of [search, tag, sort, platform]) {
      if (field.value && !(field === sort && field.value === 'featured')) params.set(field.name, field.value)
      else params.delete(field.name)
    }
    const url = new URL(location.href)
    if (url.searchParams.has('theme')) params.set('theme', url.searchParams.get('theme'))
    url.search = params
    history.replaceState(history.state, '', url)
    refreshLinks()
    results()
  }
  filters.addEventListener('input', update, { signal })
  results()
  return el('div', { class: 'listing' },
    el('div', { class: 'hero' },
      el('div', {}, el('h1', {}, t[hero]), el('p', { class: 'intro' }, t[hero + 'Intro'])),
      el('img', { width: 184, height: 184, src: site.basePath + 'assets/market-' + hero + '-hi.png',
        alt: t[hero + 'Alt'] })),
    marketNav(ctx), filters, count, grid, empty)
}
