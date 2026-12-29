import { mountShell } from '../shell/index.js'
import { messages } from '../locales/market.js'
import { hrefFor, parseRoute } from './routes.js'
import { openRegistry } from './registry.js'
import { el, button } from './dom.js'
import { listView } from './list.js'
import { marketNav, mascot } from './masthead.js'
import { detailView } from './detail.js'

const site = JSON.parse(document.querySelector('#site').textContent)
const main = document.querySelector('main')
const shell = document.querySelector('#shell')
const route = () => parseRoute(site, location.pathname)
const theme = () => document.documentElement.dataset.theme
let publication, view, dispose
history.scrollRestoration = 'manual'

function href(kind, id, locale = route().locale) {
  const search = new URLSearchParams(location.search)
  const current = route()
  if (!id && current.kind !== kind && locale === current.locale) search.delete('page')
  return hrefFor(site, { kind, id, locale, theme: theme(), search })
}
function alternate(locale) {
  const { home, kind, id } = route()
  return href(home ? null : kind, id, locale)
}
function refreshLinks() {
  for (const anchor of document.querySelectorAll('a[data-kind]')) {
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
    const data = await (id ? registry.detail(kind, id, signal) : registry.catalog(kind))
    if (signal.aborted) return
    ctx.registry = registry
    const hub = site.mode === 'hub'
    document.body.dataset.market = hub ? 'hub' : kind
    if (!hub) document.querySelector('link[rel="icon"]').href = site.basePath + 'assets/market-' + kind + 's-hi.png'
    const section = shell.querySelector('.hh-section')
    section.hidden = !hub
    if (!hub) {
      const switcher = marketNav(ctx)
      if (switcher) {
        section.after(switcher)
        signal.addEventListener('abort', () => switcher.remove(), { once: true })
      }
    }
    const expired = registry.expired()
    if (!expired && site.fixtureTime === undefined) {
      const timer = setTimeout(() => render({ y: scrollY }),
        Math.min(2147483647, registry.expiresAt - Date.now() + 1))
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    }
    document.title = (id ? data.item?.copy[locale].title ?? t[data.notice] :
      kind ? t[kind] : t.market) + ' · hi harness'
    const page = id ? data.notice
      ? el('div', { class: 'empty' }, mascot(ctx, 96), el('h1', {}, t[data.notice]),
        el('a', { href: back, 'data-back': true }, t.back))
      : detailView(data, ctx)
      : listView(data, ctx)
    main.replaceChildren(...[
      id && hub && marketNav(ctx), !id && expired && el('p', { class: 'notice' }, t.expired), page,
      el('footer', {}, mascot(ctx, 42), 'hi harness · ' + t.market),
    ].filter(Boolean))
    refreshLinks()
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

document.addEventListener('click', event => {
  const link = event.target.closest('a[data-route], a[data-back]')
  if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  if (link.hasAttribute('data-back') && history.state?.from) {
    history.back()
    return
  }
  const prior = route()
  if (link.closest('.showcase') && link.hasAttribute('aria-current')) {
    main.querySelector('.explore').click()
    return
  }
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
