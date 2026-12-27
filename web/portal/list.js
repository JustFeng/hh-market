import { en, zh } from '../locales/market.js'
import { el, image, button, icon } from './dom.js'
import { introduction, marketNav, mascot } from './masthead.js'
import { ideaText, petPreview, themePreview } from './preview.js'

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

const platforms = [['darwin', 'macOS'], ['win32', 'Windows'], ['linux', 'Linux']]

function pluginInfo({ data, version }, t) {
  const tags = platforms.filter(([key]) => compatible(data.os, key)).map(([, label]) => label)
  const evidence = el('span', { class: 'evidence' },
    data.evidence !== 'digest-only' && icon('shield'), t[data.evidence])
  const row = (label, values) => el('div', { class: 'tags' }, el('span', {}, label),
    ...values.map(value => el('span', { class: 'badge' }, value)))
  return el('div', { class: 'package' },
    el('div', { class: 'package-name' }, el('code', {}, 'npm ', data.name),
      el('span', { class: 'badge' }, 'v' + version)),
    row(t.platforms, tags.length ? tags : data.os ?? []),
    row(t.permissions, data.permissions.length ? data.permissions : [t.none]), evidence)
}

function ideaInfo(item, ctx, entry, available) {
  const { t, locale, registry, signal } = ctx
  const { data } = item
  const draft = data.mode === 'draft'
  const text = ideaText(data, locale)
  const copy = button(draft ? t.copyDraft : t.copyRef, async () => {
    if (registry.expired()) return location.reload()
    try {
      await navigator.clipboard.writeText(text)
      copy.textContent = t.copied
    } catch {
      copy.textContent = t.copyFailed
    }
  }, { class: 'copy', disabled: !available || registry.expired(), 'aria-live': 'polite' })
  copy.prepend(icon('copy'))
  entry.append(copy)
  signal.addEventListener('abort', () => copy.remove(), { once: true })
  return el('div', { class: 'prompt' },
    el('span', { class: 'badge' }, draft ? t.newChat : t.ideasList),
    el('blockquote', {}, text), el('span', { class: 'open-detail' }, t.details, icon('arrow')))
}

// Independent sites hydrate only visible previews. Keep the hub index-only and
// cancel pending work and release decoded sheets when a preview leaves the grid.
function previews(ctx) {
  const { registry, kind, signal, t } = ctx
  const tasks = new WeakMap()
  const waiting = new Set()
  const active = new Map()
  let pending = 0
  function pump() {
    while (!signal.aborted && pending < 3 && waiting.size) {
      const node = waiting.values().next().value
      waiting.delete(node)
      const controller = new AbortController()
      active.set(node, controller)
      pending++
      tasks.get(node)(controller.signal).catch(() => {
        if (!controller.signal.aborted) node.replaceChildren(t.previewError)
      }).finally(() => {
        pending--
        pump()
      })
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) {
        if (!active.has(target)) waiting.add(target)
      } else {
        waiting.delete(target)
        active.get(target)?.abort()
        active.delete(target)
      }
    }
    pump()
  }, { rootMargin: '240px 0px' })
  signal.addEventListener('abort', () => {
    observer.disconnect()
    waiting.clear()
    for (const controller of active.values()) controller.abort()
    active.clear()
  }, { once: true })
  return (card, link, entry) => {
    const slot = el('div', { class: 'showroom' }, t.loading)
    tasks.set(slot, async signal => {
      const { item, availability } = await registry.detail(kind, card.id, signal)
      signal.throwIfAborted()
      const preview = { ...ctx, signal, link, archive: () => registry.bytes(item.data.archive, signal) }
      const content = kind === 'theme' ? themePreview(item, preview, true)
        : kind === 'pet' ? petPreview(item, preview, true)
        : kind === 'plugin' ? pluginInfo(item, t)
        : ideaInfo(item, preview, entry, availability === 'ready')
      slot.replaceChildren(content)
      signal.addEventListener('abort', () => slot.replaceChildren(t.loading), { once: true })
    })
    observer.observe(slot)
    return slot
  }
}

function cardLink(card, ctx, preview) {
  const { t, locale, href } = ctx
  const kind = card.id.split('/')[0]
  const copy = card.copy[locale]
  const link = el('a', { class: 'card', href: href(kind, card.id), 'data-focus': card.id,
    'data-route': true, 'data-category': kind })
  const entry = preview && kind === 'idea' ? el('article', { class: 'idea-entry' }, link) : link
  const visual = preview?.(card, link, entry)
  const stage = kind === 'pet' || kind === 'theme'
  const badge = card.availability === 'view-only' && el('span', { class: 'badge' }, t.viewOnly)
  const byline = el('div', { class: 'byline' }, el('span', {}, card.author),
    !(preview && kind === 'plugin') && el('span', {}, card.version))
  const label = !preview && el('div', { class: 'card-head' },
    el('span', { class: 'thumb' }, card.thumbnail ? image(card.thumbnail, '', ctx) : icon(kind)),
    el('span', {}, t[kind]), badge, icon('arrow'))
  link.append(...[stage && visual, label,
    el('div', { class: 'card-title' }, el('h2', {}, copy.title), preview && badge,
      preview && kind !== 'idea' && icon('arrow')),
    el('p', {}, copy.summary), !stage && visual, byline].filter(Boolean))
  return { entry, link }
}

export function listView(cards, ctx) {
  const { site, t, kind, locale, signal, refreshLinks } = ctx
  const hub = site.mode === 'hub'
  const preview = hub ? null : previews(ctx)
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
    [['', t.platform], ...platforms])
  const filters = el('div', { class: 'filters', role: 'search' },
    el('label', { class: 'search' }, icon('search'), search), platform, tag, sort)
  const grid = el('div', { class: 'cards' })
  const count = el('p', { class: 'count', role: 'status' })
  const empty = el('section', { class: 'empty' }, mascot(ctx, 96), el('h2', {}, t.empty), el('p', {}, t.emptyHint),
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
      if (!rendered.has(card)) rendered.set(card, cardLink(card, ctx, preview))
      const { link, entry } = rendered.get(card)
      link.href = ctx.href(card.id.split('/')[0], card.id)
      return entry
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
  const nav = hub && marketNav(ctx, true)
  const heading = el('div', { class: 'directory' },
    !nav && icon('sprout'), el('h2', {}, kind ? t[kind] : t.directory), count)
  if (nav) {
    const all = nav.querySelector('[data-kind="all"]')
    if (!kind) heading.querySelector('h2').replaceChildren(all)
    else heading.prepend(all)
    nav.append(heading)
  }
  return el('div', { class: 'listing' },
    introduction(ctx, search), nav || heading, filters, grid, empty)
}
