// A dotted, two-stroke hi mark behind the illustration. Rasterize only on resize.
function signature(size, color) {
  const mark = document.createElement('canvas')
  mark.width = Math.round(size * 2)
  mark.height = Math.round(size)
  const pen = mark.getContext('2d')
  pen.scale(size / 240, size / 240)
  pen.lineWidth = 27
  pen.lineCap = 'round'
  pen.strokeStyle = pen.fillStyle = color
  pen.stroke(new Path2D('M30 193 Q49 111 66 55 M46 132 C75 72 123 90 106 149 S123 200 149 180 M408 100 C386 182 384 228 453 179'))
  pen.beginPath()
  pen.arc(422, 52, 17, 0, 2 * Math.PI)
  pen.fill()
  pen.resetTransform()
  pen.globalCompositeOperation = 'destination-in'
  const pitch = Math.max(3.5, size / 62)
  pen.beginPath()
  for (let y = 0; y < size; y += pitch) {
    for (let x = 0; x < size * 2; x += pitch) {
      pen.moveTo(x + pitch * .28, y)
      pen.arc(x, y, pitch * .28, 0, Math.PI * 2)
    }
  }
  pen.fill()
  return mark
}

export function ambient(stage, signal) {
  const canvas = stage.querySelector('.wave')
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const hero = stage.parentElement
  let width, height, color, mark, size, center, visible = false
  const spark = new Path2D('M0 -10 Q1 -1 9 0 Q1 1 0 10 Q-1 1 -9 0 Q-1 -1 0 -10')
  let frame, last = 0, pointer = 0, drift = 0

  function draw(time) {
    const s = size
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = ctx.strokeStyle = color
    ctx.lineCap = 'round'
    drift += (pointer - drift) * .09
    ctx.globalAlpha = .45
    ctx.drawImage(mark, center - s + drift * 7, (height - s) / 2, 2 * s, s)
    // A ribbon of dots bends behind the mark, tapering out on both edges.
    const pitch = Math.max(7, width / 96)
    for (let row = -8; row <= 8; row++) {
      const depth = row / 8
      ctx.globalAlpha = .46 * (1 - .88 * depth ** 2)
      ctx.beginPath()
      for (let x = 0; x < width; x += pitch) {
        const u = x / width
        const phase = u * 7.2 + depth * .85 + Math.sin(time * .6) * .38 + drift * .24
        const y = height * (.56 + depth * .174 + Math.sin(phase) * .174) + Math.cos(time + u * 14) * 6
        const r = Math.min(1, u * 5, (1 - u) * 6) * (1.14 + Math.sin(phase - time) * .44)
        ctx.moveTo(x + r, y)
        ctx.arc(x, y, r, 0, Math.PI * 2)
      }
      ctx.fill()
    }
    // Short constellations and drifting strokes, anchored to the mascot.
    ctx.save()
    ctx.translate(center + drift * 10, height / 2)
    ctx.scale(s / 250, s / 250)
    for (const side of [-1, 1]) {
      ctx.save()
      ctx.scale(side, side)
      const shift = Math.sin(time + side) * 6
      const nodes = [[138, -83 + shift], [235 + shift, -106], [294, -39 - shift]]
      ctx.lineWidth = 1
      ctx.globalAlpha = .38
      ctx.beginPath()
      for (const [x, y] of nodes) ctx.lineTo(x, y)
      ctx.stroke()
      for (const [x, y] of nodes) {
        ctx.globalAlpha = .83
        ctx.beginPath()
        ctx.arc(x, y, 3, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.lineWidth = 5
      ctx.globalAlpha = .55
      ctx.beginPath()
      ctx.moveTo(130, 104 + shift)
      ctx.lineTo(156, 93 + shift)
      ctx.stroke()
      ctx.translate(300, 49 + shift)
      ctx.rotate(shift * .04)
      ctx.globalAlpha = .94
      ctx.fill(spark)
      ctx.restore()
    }
    ctx.restore()
  }

  function tick(now) {
    if (now - last >= 1000 / 30) {
      last = now
      draw(now / 1000)
    }
    frame = requestAnimationFrame(tick)
  }
  function sync() {
    cancelAnimationFrame(frame)
    if (!visible || document.hidden || !mark || signal.aborted) return
    if (motion.matches) {
      drift = pointer = 0
      draw(0)
    } else frame = requestAnimationFrame(tick)
  }
  function prepare() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    if (!width || !height) return
    const dpr = Math.min(devicePixelRatio, 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    center = width / 2
    size = Math.min(width * .37, height * .73)
    color = getComputedStyle(canvas).color
    mark = signature(size * dpr, color)
    sync()
  }
  const resize = new ResizeObserver(prepare)
  const theme = new MutationObserver(prepare)
  const viewport = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    sync()
  })
  resize.observe(canvas)
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  viewport.observe(canvas)
  hero.addEventListener('pointermove', event => {
    if (!motion.matches) pointer = (event.clientX / innerWidth - .5) * 2
  }, { signal })
  hero.addEventListener('pointerleave', () => { pointer = 0 }, { signal })
  document.addEventListener('visibilitychange', sync, { signal })
  motion.addEventListener('change', sync, { signal })
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame)
    resize.disconnect()
    theme.disconnect()
    viewport.disconnect()
  }, { once: true })
}
