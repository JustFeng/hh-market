export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value)
    else node.setAttribute(name, value === true ? '' : value)
  }
  node.append(...children.filter(child => child != null && child !== false))
  return node
}

export function button(label, onclick, attrs = {}) {
  return el('button', { type: 'button', onclick, ...attrs }, label)
}

const icons = {
  idea: 'M9 17c0-3-4-3.5-4-8a7 7 0 1 1 14 0c0 4.5-4 5-4 8H9Zm1 4h4m-2-4v-6m-2-2 2 2 2-2',
  pet: 'M12 11c-3 0-5 3-6 5s0 5 3 4l3-1 3 1c3 1 4-2 3-4s-3-5-6-5ZM4 8a2 2.5 0 1 0 .1 0ZM9 3a2 2.5 0 1 0 .1 0ZM15 3a2 2.5 0 1 0 .1 0ZM20 8a2 2.5 0 1 0 .1 0Z',
  theme: 'M5 3h14v7H5zM19 6h3v7H12v3m-2 0h4v5h-4z',
  plugin: 'M9 3H4v6a3 3 0 1 1 0 6v5h5a3 3 0 1 1 6 0h5v-5a3 3 0 1 0 0-6V3h-5a3 3 0 1 1-6 0Z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  sprout: 'M12 21v-4C12 10 15 5 22 4c0 7-3 10-9 10M12 19C12 12 9 9 2 9c0 6 4 9 10 9',
  down: 'M12 4v16m-7-7 7 7 7-7',
  chevron: 'm6 9 6 6 6-6',
  shield: 'M12 2 3 6v5c0 5 4 9 9 11 5-2 9-6 9-11V6L12 2Zm-4 10 3 3 5-6',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
}
export function icon(name) {
  const node = el('span', { class: 'icon', 'aria-hidden': true })
  node.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="${icons[name]}"/></svg>`
  return node
}

export function objectURL(bytes, type, signal) {
  signal.throwIfAborted()
  const url = URL.createObjectURL(new Blob([bytes], { type }))
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true })
  return url
}

export function image(ref, alt, { registry, signal, t }) {
  const img = el('img', { alt, decoding: 'async' })
  const fallback = () => img.replaceWith(el('span', { class: 'soft' }, t.previewError))
  img.onerror = fallback
  registry.bytes(ref, signal).then(bytes => {
    img.src = objectURL(bytes, ref.mediaType, signal)
  }).catch(fallback)
  return img
}
