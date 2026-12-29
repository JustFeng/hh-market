import { el, button } from './dom.js'
import { appLink, importLink } from './routes.js'

export function importAction(kind, item, ctx, blocked, detail = false) {
  const { registry, site, t, signal } = ctx
  const style = detail ? 'primary action import' : 'action import'
  if (blocked || registry.expired()) return button(t.importItem, null, { class: style, disabled: true })

  const href = importLink(kind, item.id, location.origin, site.basePath)
  const link = el('a', { class: style, href }, t.importItem)
  const help = el('div', { class: 'import-help', hidden: true, 'aria-live': 'polite' })
  const status = el('p', { role: 'status' })
  const text = el('input', { value: href, readonly: true, hidden: true, 'aria-label': t.copyLink })
  const copy = button(t.copyLink, async () => {
    try {
      await navigator.clipboard.writeText(href)
      status.textContent = t.copied
    } catch {
      text.hidden = false
      text.select()
      status.textContent = t.denied
    }
  })
  const alternative = detail
    ? el('a', { href: appLink(registry.id, item) }, t.open)
    : el('a', { href: ctx.href(kind, item.id), 'data-route': true, 'data-focus': item.id }, t.details)
  help.append(el('p', {}, t.importHelp), copy, alternative, text, status)
  link.addEventListener('click', event => {
    if (registry.expired() || signal.aborted) {
      event.preventDefault()
      return
    }
    // Browsers cannot reliably indicate whether another app handled the protocol.
    help.hidden = false
  })
  return el('div', { class: 'handoff' }, link, help)
}
