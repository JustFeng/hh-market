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
