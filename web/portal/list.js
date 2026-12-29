import { compatible, defaultPageSize, pageNumber } from './catalog.js'
import { importAction } from './import.js'
import { el, image, button, icon } from './dom.js'
import { introduction, marketNav, mascot } from './masthead.js'
import { ideaText, petPreview, themePreview } from './preview.js'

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
  const entry = preview && kind === 'idea' ? el('div', { class: 'idea-entry' }, link) : link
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
  return el('article', { class: 'market-entry', 'data-category': kind }, entry,
    importAction(kind, card, ctx, card.availability !== 'ready'))
}

export function listView(catalog, ctx) {
  const { site, t, kind, locale, signal, refreshLinks } = ctx
  const hub = site.mode === 'hub'
  const params = new URLSearchParams(location.search)
  const search = el('input', { type: 'search', name: 'q', placeholder: t.search,
    'aria-label': t.search, value: params.get('q') ?? '' })
  function select(name, label, values) {
    const field = el('select', { name, 'aria-label': label },
      ...values.map(([value, title]) => el('option', { value }, title)))
    if (values.some(([key]) => key === params.get(name))) field.value = params.get(name)
    return field
  }
  const tags = new Set(catalog.tags)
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
  const size = pageNumber(params.get('pageSize'), defaultPageSize, 100)
  const sizes = [...new Set([1, 6, defaultPageSize, 24, 48, 100, size])].sort((a, b) => a - b)
  const pageSize = select('pageSize', t.pageSize, sizes.map(n => [String(n), String(n)]))
  pageSize.value = String(size)
  const previous = button(t.previous, () => turn(-1))
  const next = button(t.next, () => turn(1))
  const progress = el('span', { role: 'status' })
  const pager = el('div', { class: 'pagination', role: 'group', 'aria-label': t.pagination },
    el('label', {}, t.pageSize, pageSize), previous, progress, next)
  let page, batch
  signal.addEventListener('abort', () => batch?.abort(), { once: true })
  function results() {
    let result = catalog.list(params, locale)
    const { total } = result
    const pages = Math.max(1, Math.ceil(total / result.pageSize))
    if (result.page > pages) {
      params.set('page', String(pages))
      save()
      result = catalog.list(params, locale)
    }
    page = result.page
    count.textContent = new Intl.NumberFormat(locale).format(total) + ' ' +
      (total === 1 ? t.result : t.results)
    empty.hidden = total > 0
    pager.hidden = !total
    progress.textContent = t.page + ' ' + page + ' / ' + pages
    previous.disabled = page === 1
    next.disabled = page === pages
    batch?.abort()
    batch = new AbortController()
    const context = { ...ctx, signal: batch.signal }
    const preview = hub ? null : previews(context)
    grid.replaceChildren(...result.items.map(card => cardLink(card, context, preview)))
  }
  function turn(delta) {
    params.set('page', String(page + delta))
    save()
    results()
    grid.querySelector('.card')?.focus()
  }
  pageSize.addEventListener('change', () => {
    params.set('pageSize', pageSize.value)
    update()
  }, { signal })
  function update() {
    params.delete('page')
    for (const field of [search, tag, sort, platform]) {
      if (field.value && !(field === sort && field.value === 'featured')) params.set(field.name, field.value)
      else params.delete(field.name)
    }
    save()
    results()
  }
  function save() {
    const url = new URL(location.href)
    if (url.searchParams.has('theme')) params.set('theme', url.searchParams.get('theme'))
    url.search = params
    history.replaceState(history.state, '', url)
    refreshLinks()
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
    introduction(ctx, search), nav || heading, filters, grid, empty, pager)
}
