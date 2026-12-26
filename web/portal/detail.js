import { appLink } from './routes.js'
import { el, button, objectURL, image } from './dom.js'
import { petPreview, themePreview } from './preview.js'
import { reportDownload } from './registry.js'
import { compatible } from './list.js'

function facts(rows) {
  const dl = el('dl')
  for (const [label, value] of rows) {
    if (value) dl.append(el('dt', {}, label), el('dd', {}, value))
  }
  return dl
}

function pluginPreview(item, ctx, spec) {
  const { data, preview } = item
  const { locale, t } = ctx
  const platforms = [...data.os ?? [], ...data.cpu ?? [], data.node && 'Node ' + data.node].filter(Boolean)
  return el('div', { class: 'plugin-preview' },
    preview && image(preview.image, preview.alt[locale], ctx),
    facts([
      [t.package, el('code', {}, spec)],
      [t.platforms, platforms.join(' · ') || t.any],
      [t.runtime, data.runtimeApi],
      [t.permissions, data.permissions.join(', ') || t.none],
      [t.evidence, el('span', { class: 'badge' }, t[data.evidence])],
      [t.code, data.codeCommit], [t.integrityLabel, el('code', {}, data.integrity)],
    ]))
}

export function detailView({ item, availability }, ctx) {
  const { t, locale, registry, signal, back } = ctx
  const { kind, data, author, source, version, license } = item
  const copy = item.copy[locale]
  const spec = kind === 'plugin' && data.name + '@' + version
  const digestOnly = data.evidence === 'digest-only'
  const unsupported = !compatible(data.os, new URLSearchParams(location.search).get('platform'))
  const blocked = availability !== 'ready' || registry.expired() || digestOnly || unsupported
  const notice = el('p', { role: 'status', class: 'feedback' })
  const open = blocked ? button(t.open, null, { disabled: true, class: 'primary' })
    : el('a', { class: 'primary action', href: appLink(registry.id, item) }, t.open)
  let resource
  const archive = () => resource ??= registry.bytes(data.archive, signal).catch(error => {
    resource = null
    throw error
  })
  async function download() {
    fallback.disabled = true
    notice.textContent = t.downloading
    try {
      const bytes = await archive()
      signal.throwIfAborted()
      if (registry.expired()) return location.reload()
      const href = objectURL(bytes, data.archive.mediaType, signal)
      const ext = data.archive.path.split('.').pop()
      el('a', { href, download: item.slug + '-' + version + '.' + ext }).click()
      reportDownload(item)
      notice.textContent = t.downloaded
    } catch (error) {
      notice.textContent = error.message === 'integrity' ? t.integrity : t.failed
    } finally {
      fallback.disabled = false
    }
  }
  const draft = data.mode === 'draft'
  const text = kind === 'idea'
    ? draft ? data.text[locale] : data.pluginId + ' / ' + data.ideaId
    : spec ? 'hh install ' + spec : null
  const action = data.archive
    ? t.download + ' ' + data.archive.path.split('.').pop().toUpperCase()
    : spec ? t.copyCommand : draft ? t.copyDraft : t.copyRef
  const fallback = button(action, data.archive ? download : async () => {
    try {
      await navigator.clipboard.writeText(text)
      notice.textContent = t.copied
    } catch {
      notice.textContent = t.denied
    }
  }, { disabled: blocked })
  const preview = kind === 'pet' ? petPreview(item, { ...ctx, archive })
    : kind === 'theme' ? themePreview(item, { ...ctx, archive })
    : kind === 'plugin' ? pluginPreview(item, ctx, spec)
    : el('pre', { class: 'draft', tabindex: 0 }, text)
  const hint = kind === 'idea' ? t[data.mode + 'Hint'] : t[kind + 'Hint']
  const sourceNode = source.publicUrl
    ? el('a', { href: source.publicUrl, rel: 'noreferrer' }, source.sourceId)
    : source.sourceId
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(item.updatedAt))
  const problem = digestOnly ? t.warning : unsupported ? t.incompatible : t.restricted
  return el('article', { class: 'detail' },
    el('a', { class: 'back', href: back, 'data-back': true }, '← ', t.back),
    el('div', { class: 'detail-grid' },
      el('div', {},
        el('p', { class: 'eyebrow' }, t[kind], ' / ', version),
        el('h1', {}, copy.title), el('p', { class: 'intro' }, copy.summary),
        copy.description && el('p', {}, copy.description),
        el('h2', {}, kind === 'idea' ? t[data.mode] : t.preview), preview),
      el('aside', {},
        blocked && el('p', { class: 'notice' }, registry.expired() ? t.expired : problem),
        spec && el('pre', { class: 'command', tabindex: 0 }, text),
        el('div', { class: 'actions' }, open, fallback), notice,
        el('p', { class: 'soft' }, t.previewHint, ' ', hint, ' ', t.compatibility),
        facts([[t.author, author], [t.version, version], [t.updated, date], [t.source, sourceNode],
          [t.manifest, data.manifestId], [t.license, license], [t.commit, source.commit]]))))
}
