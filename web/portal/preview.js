import { button, el, image } from './dom.js'

const decoder = new TextDecoder('utf-8', { fatal: true })
function requirePreview(ok) {
  if (!ok) throw new Error('previewError')
}

// Read only the named manifest or PNG from a verified package. No paths are
// extracted to disk. Reject encryption, ZIP64 and oversized inflation.
export async function member(bytes, name, limit) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const u16 = offset => view.getUint16(offset, true)
  const u32 = offset => view.getUint32(offset, true)
  const end = bytes.length - 22
  requirePreview(end > 0 && u32(end) === 0x06054b50 && u16(end + 10) <= 512)
  let offset = u32(end + 16)
  for (let i = 0; i < u16(end + 10); i++) {
    requirePreview(u32(offset) === 0x02014b50)
    const size = u16(offset + 28)
    const entry = decoder.decode(bytes.subarray(offset + 46, offset + 46 + size))
    if (entry === name) {
      const method = u16(offset + 10)
      const compressed = u32(offset + 20)
      const length = u32(offset + 24)
      const local = u32(offset + 42)
      requirePreview(length <= limit && !(u16(offset + 8) & 1) && u32(local) === 0x04034b50)
      const start = local + 30 + u16(local + 26) + u16(local + 28)
      requirePreview(start + compressed <= u32(end + 16))
      const data = bytes.subarray(start, start + compressed)
      if (method === 0 && data.length === length) return data
      requirePreview(method === 8)
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
      const result = new Uint8Array(length)
      let total = 0
      for await (const chunk of stream) {
        requirePreview(total + chunk.length <= length)
        result.set(chunk, total)
        total += chunk.length
      }
      requirePreview(total === length)
      return result
    }
    offset += 46 + size + u16(offset + 30) + u16(offset + 32)
  }
  throw new Error('previewError')
}

async function manifest(item, bytes) {
  const raw = item.data.archive.mediaType === 'application/json'
    ? bytes : await member(bytes, item.kind + '.json', 65536)
  const record = JSON.parse(decoder.decode(raw))
  requirePreview(record.id === item.data.manifestId && record.version === item.version &&
    record.kind === item.kind)
  return record
}

export function ideaText(data, locale) {
  return data.mode === 'draft' ? data.text[locale] : data.pluginId + ' / ' + data.ideaId
}

export function themePreview(item, ctx, compact = false) {
  const { t, locale, archive, signal } = ctx
  const group = el('div', { class: 'themes' }, t.loading)
  async function show() {
    const theme = await manifest(item, await archive())
    signal.throwIfAborted()
    group.replaceChildren()
    for (const mode of ['light', 'dark']) {
      const panel = el('div', { class: 'sample', 'data-theme': mode },
        el('strong', {}, t[mode]), el('span', {}, t.sample), el('p', {}, t.reply))
      const colors = theme[mode]?.colors
      for (const token of ['background', 'foreground', 'sidebar', 'userBubble', 'accent']) {
        const color = colors?.[token]
        if (typeof color === 'string' && /^#[a-f0-9]{6}$/i.test(color)) {
          panel.style.setProperty('--sample-' + token, color)
        }
      }
      if (compact) panel.append(el('i', { class: 'composer', 'aria-hidden': true }))
      if (item.preview) panel.append(image(item.preview.image, item.preview.alt[locale], ctx))
      group.append(panel)
    }
  }
  show().catch(() => group.replaceChildren(t.previewError))
  return group
}

async function greeting(item, bytes) {
  const { pet } = await manifest(item, bytes)
  const clip = pet.clips.greet ?? pet.clips.idle
  const path = clip.atlas ?? pet.atlas
  const grid = pet.sheets?.find(sheet => sheet.atlas === path) ?? pet
  const { columns, rows } = grid
  const { frameWidth: w, frameHeight: h } = pet
  requirePreview(/^assets\/[a-zA-Z0-9_-]+\.png$/.test(path) &&
    [columns, rows, w, h].every(n => Number.isSafeInteger(n) && n > 0 && n <= 1024) &&
    w * columns * h * rows <= 16000000 && clip.frames.length > 0 && clip.frames.length <= 500 &&
    clip.frames.every(n => Number.isInteger(n) && n >= 0 && n < columns * rows))
  const png = await member(bytes, path, 8388608)
  const header = new DataView(png.buffer, png.byteOffset, png.length)
  requirePreview(header.getUint32(0) === 0x89504e47 &&
    header.getUint32(16) === w * columns && header.getUint32(20) === h * rows)
  const sheet = await createImageBitmap(new Blob([png], { type: 'image/png' }))
  return { sheet, clip, columns, w, h }
}

export function petPreview(item, ctx, automatic = false) {
  const { t, locale, archive, signal } = ctx
  const poster = image(item.data.poster, item.preview?.alt[locale] ?? item.copy[locale].title, ctx)
  const canvas = el('canvas', { hidden: true, 'aria-hidden': true })
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const label = () => motion.matches ? t.frame : t.play
  const control = button(label(), play)
  const figure = el('div', { class: 'pet-stage' }, poster, canvas, !automatic && control)
  let timer, sprite, index = 0, visible = false
  function stop() {
    clearTimeout(timer)
    timer = null
    index = 0
    canvas.hidden = true
    poster.hidden = false
    control.textContent = label()
  }
  function draw() {
    const { w, h, columns, sheet, clip } = sprite
    const frame = clip.frames[index]
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const context = canvas.getContext('2d')
    context.clearRect(0, 0, w, h)
    context.drawImage(sheet, frame % columns * w, Math.floor(frame / columns) * h,
      w, h, 0, 0, w, h)
    canvas.hidden = false
    poster.hidden = true
    const delay = Math.min(1000, Math.max(50, Number(clip.durationsMs?.[index]) || 100))
    index = (index + 1) % clip.frames.length
    if (!motion.matches) {
      control.textContent = t.stop
      timer = setTimeout(index ? draw : stop, delay)
    }
  }
  async function play() {
    if (signal.aborted || control.disabled || (automatic && (motion.matches || !visible || document.hidden))) return
    if (timer) {
      if (!automatic) stop()
      return
    }
    control.disabled = true
    try {
      sprite ??= await greeting(item, await archive())
      if (signal.aborted) return sprite.sheet.close()
      const rect = figure.getBoundingClientRect()
      if (!document.hidden && rect.bottom > 0 && rect.top < innerHeight &&
          (!automatic || (visible && !motion.matches))) draw()
      control.disabled = false
    } catch {
      control.textContent = t.previewError
    }
  }
  function sync() {
    stop()
    if (automatic) play()
  }
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    if (!visible || automatic) sync()
  })
  observer.observe(figure)
  if (automatic) {
    ctx.link.addEventListener('pointerenter', play, { signal })
    ctx.link.addEventListener('focus', play, { signal })
  }
  document.addEventListener('visibilitychange', sync, { signal })
  motion.addEventListener('change', sync, { signal })
  signal.addEventListener('abort', () => {
    stop()
    observer.disconnect()
    sprite?.sheet.close()
  }, { once: true })
  return figure
}
