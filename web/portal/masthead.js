import { el, icon, button } from './dom.js'
import { ambient } from './ambient.js'

function marketLink({ site, t, href, kind, registry, locale }, key, tile = false) {
  const local = !key || site.enabled.includes(key)
  const count = registry.counts[key]
  const label = key ? t[key] : t.all
  const link = el('a', { href: href(key), 'data-route': local,
    'data-kind': key ?? 'all', 'aria-current': key === kind ? 'page' : null,
    rel: local ? null : 'noreferrer' })
  if (tile) {
    const total = Number.isInteger(count) ? new Intl.NumberFormat(locale).format(count) +
      ' ' + (count === 1 ? t.item : t.items) : null
    link.append(el('img', { width: 92, height: 92, alt: '',
      src: site.basePath + 'assets/market-' + key + 's-hi.png' }),
    el('span', {}, el('strong', {}, label), total && el('small', {}, total)), icon('arrow'))
  } else link.append(label, local ? '' : ' ↗')
  return link
}

export function marketNav(ctx, showcase = false) {
  const { site, t, kind, signal } = ctx
  const choices = Object.keys(site.routes)
  if (!site.crossNav || choices.length < 2) return null
  const nav = el('nav', { class: 'markets', 'aria-label': t.markets })
  if (site.mode === 'hub') {
    if (showcase) {
      nav.classList.add('showcase')
      nav.style.setProperty('--columns', choices.length)
      nav.append(...choices.map(k => marketLink(ctx, k, true)))
      const all = marketLink(ctx, null)
      all.replaceChildren(icon('sprout'), kind ? t.all : t.directory)
      nav.append(all)
    } else nav.append(...[null, ...choices].map(k => marketLink(ctx, k)))
    return nav
  }
  nav.append(...choices.map(k => marketLink(ctx, k)))
  const trigger = el('summary', { 'aria-label': t.markets, title: t.markets }, t[kind], icon('chevron'))
  const switcher = el('details', { class: 'switcher' }, trigger, nav)
  document.addEventListener('click', event => {
    if (!switcher.contains(event.target)) switcher.open = false
  }, { signal })
  switcher.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      switcher.open = false
      trigger.focus()
    }
  })
  return switcher
}

export function introduction(ctx, search) {
  const { site, kind, t, signal } = ctx
  const hub = site.mode === 'hub'
  const hero = hub ? 'hero' : kind + 's'
  const stage = el('div', { class: 'stage' },
    el('canvas', { class: 'wave', 'aria-hidden': true }),
    el('img', { width: 320, height: 320, src: site.basePath + 'assets/market-' + hero + '-hi.png',
      alt: t[hero + 'Alt'] }))
  const title = el('h1', {}, t[hero])
  if (hub) title.replaceChildren(t.hero.slice(0, -t.market.length), el('span', { class: 'dot-type' }, t.market))
  const intro = el('section', { class: 'hero' },
    el('div', { class: 'hero-copy' }, title, el('p', { class: 'intro' }, t[hero + 'Intro']),
      hub && button(t.explore, () => {
        search.focus({ preventScroll: true })
        search.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant' : 'smooth' })
      }, { class: 'explore' })), stage)
  intro.querySelector('.explore')?.append(icon('down'))
  ambient(stage, signal)
  return intro
}

export function mascot(ctx, size) {
  const name = ctx.site.mode === 'hub' ? 'hero' : ctx.kind + 's'
  return el('img', { src: ctx.site.basePath + 'assets/market-' + name + '-hi.png',
    width: size, height: size, alt: '' })
}
