import { mountShell } from '../shell/index.js'
import { messages } from '../locales/market.js'
import { hrefFor, parseRoute } from './routes.js'
import { openRegistry } from './registry.js'
import { el, button } from './dom.js'
import { listView, marketNav } from './list.js'
import { detailView } from './detail.js'

const site = JSON.parse(document.querySelector('#site').textContent)
const main = document.querySelector('main')
const shell = document.querySelector('#shell')
const route = () => parseRoute(site, location.pathname)
const theme = () => document.documentElement.dataset.theme
let publication, view, dispose
history.scrollRestoration = 'manual'

function href(kind, id, locale = route().locale) {
  return hrefFor(site, { kind, id, locale, theme: theme(), search: location.search })
}
function alternate(locale) {
  const { home, kind, id } = route()
  return href(home ? null : kind, id, locale)
}
function refreshLinks() {
  for (const anchor of main.querySelectorAll('[data-kind]')) {
    const key = anchor.dataset.kind
    anchor.href = href(key === 'all' ? null : key)
  }
  for (const link of document.querySelectorAll('[hreflang]')) {
    link.href = alternate(link.hreflang)
  }
}
function mount() {
  dispose?.()
  dispose = mountShell(shell, {
    locale: route().locale, theme: theme(), section: 'portal',
    onLocale(locale) {
      const y = scrollY
      history.replaceState(history.state, '', alternate(locale))
      render({ y })
    },
    onTheme(next) {
      const url = new URL(location.href)
      if (url.searchParams.has('theme')) {
        url.searchParams.set('theme', next)
        history.replaceState(history.state, '', url)
      }
      refreshLinks()
      for (const link of main.querySelectorAll('a[data-route], a[data-back]')) {
        const to = new URL(link.href)
        if (to.searchParams.has('theme')) {
          to.searchParams.set('theme', next)
          link.href = to
        }
      }
    },
  })
}

async function render({ y = 0, focus, moveFocus = false } = {}) {
  view?.abort()
  view = new AbortController()
  const { signal } = view
  const { kind, id, locale } = route()
  const t = messages[locale]
  const back = href(history.state?.from ? history.state.from.kind : kind)
  const ctx = { site, kind, locale, t, href, signal, back, refreshLinks }
  try {
    main.setAttribute('aria-busy', 'true')
    if (id || !publication) main.replaceChildren(el('p', { role: 'status' }, t.loading))
    const registry = await (publication ??= openRegistry(site))
    const data = await (id ? registry.detail(kind, id) : registry.list(kind))
    if (signal.aborted) return
    ctx.registry = registry
    const expired = registry.expired()
    if (!expired && site.fixtureTime === undefined) {
      const timer = setTimeout(() => render({ y: scrollY }),
        Math.min(2147483647, registry.expiresAt - Date.now() + 1))
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    }
    document.title = (id ? data.item?.copy[locale].title ?? t[data.notice] :
      kind ? t[kind] : t.market) + ' · hi harness'
    const page = id ? data.notice
      ? el('div', { class: 'empty' }, el('h1', {}, t[data.notice]),
        el('a', { href: back, 'data-back': true }, t.back))
      : detailView(data, ctx)
      : listView(data, ctx)
    main.replaceChildren(...[
      id && marketNav(ctx), !id && expired && el('p', { class: 'notice' }, t.expired), page,
    ].filter(Boolean))
    refreshLinks()
    const active = main.querySelector('[aria-current]')
    if (active) active.parentElement.scrollLeft = active.offsetLeft - active.parentElement.offsetLeft - 12
    const target = focus && [...main.querySelectorAll('[data-focus]')].find(a => a.dataset.focus === focus)
    if (target || moveFocus) (target || main).focus({ preventScroll: true })
    window.scrollTo(0, y)
  } catch (error) {
    if (signal.aborted) return
    publication = null
    const message = error.message === 'integrity' ? t.integrity : t.failed
    main.replaceChildren(el('div', { class: 'empty', role: 'alert' }, el('p', {}, message),
      button(t.retry, () => location.reload())))
  } finally {
    if (!signal.aborted) main.removeAttribute('aria-busy')
  }
}

main.addEventListener('click', event => {
  const link = event.target.closest('a[data-route], a[data-back]')
  if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  if (link.hasAttribute('data-back') && history.state?.from) {
    history.back()
    return
  }
  const prior = route()
  history.replaceState({ ...history.state, y: scrollY, focus: link.dataset.focus }, '')
  const from = link.dataset.focus ? { kind: prior.kind } : null
  history.pushState({ from }, '', link.href)
  render({ moveFocus: true })
})
window.addEventListener('popstate', event => {
  const url = new URL(location.href)
  const { locale } = route()
  const lang = document.documentElement.lang
  if (url.searchParams.has('theme')) url.searchParams.set('theme', theme())
  if (locale !== lang) url.pathname = new URL(alternate(lang), location.href).pathname
  history.replaceState(event.state, '', url)
  render({ ...event.state, moveFocus: true })
})
mount()
render()
