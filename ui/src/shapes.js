// The lines and areas of a script's inputs, drawn over the live view and dragged there.
// A point is [x, y] in fractions of the picture. The layer covers exactly the picture inside the
// pane (the video is fitted with object-fit: contain), so a point lands where the camera sees it.

const NS = 'http://www.w3.org/2000/svg'
const round = (n) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000

/**
 * `pane` is the live pane, `video` its video element. `onChange(name, points)` is told after every
 * finished drag, added or removed corner. `show(list)` takes the shapes to draw:
 * [{ name, label, type: 'line' | 'area', points, color }]; an empty list removes the layer.
 */
export function createShapes({ pane, video, onChange }) {
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('class', 'shapes')
  svg.hidden = true
  video.after(svg)
  let list = []
  let size = { w: 0, h: 0 }
  let drag = null // { shape, index (-1 moves the whole shape), start: [x, y], from: points }

  // Where the picture is inside the pane.
  function place() {
    const box = video.getBoundingClientRect()
    const ratio = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9
    let w = box.width, h = box.width / ratio
    if (h > box.height) { h = box.height; w = h * ratio }
    size = { w, h }
    svg.style.width = w + 'px'
    svg.style.height = h + 'px'
    svg.style.left = (box.width - w) / 2 + 'px'
    svg.style.top = (box.height - h) / 2 + 'px'
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h)
  }
  const px = (p) => [p[0] * size.w, p[1] * size.h]

  function draw() {
    svg.hidden = list.length === 0
    if (svg.hidden) { svg.replaceChildren(); return }
    place()
    let html = ''
    list.forEach((shape, s) => {
      const at = shape.points.map(px)
      const path = at.map((p) => p.join(',')).join(' ')
      const mid = at.reduce((a, p) => [a[0] + p[0] / at.length, a[1] + p[1] / at.length], [0, 0])
      html += '<g data-shape="' + s + '" style="--c:' + shape.color + '">'
      html += shape.type === 'area' ? '<polygon class="body" points="' + path + '"/>' : '<polyline class="body" points="' + path + '"/><polyline class="grab" points="' + path + '"/>'
      if (shape.type === 'line') {
        // The arrow shows the side that counts as direction 1: the right side, seen from the first point.
        const dx = at[1][0] - at[0][0], dy = at[1][1] - at[0][1]
        const len = Math.hypot(dx, dy) || 1
        const nx = -dy / len, ny = dx / len
        const tip = [mid[0] + nx * 26, mid[1] + ny * 26]
        html += '<line class="arrow" x1="' + mid[0] + '" y1="' + mid[1] + '" x2="' + tip[0] + '" y2="' + tip[1] + '"/>'
        html += '<polygon class="head" points="' + [[tip[0] + nx * 9, tip[1] + ny * 9], [tip[0] + (dx / len) * 6, tip[1] + (dy / len) * 6], [tip[0] - (dx / len) * 6, tip[1] - (dy / len) * 6]].map((p) => p.join(',')).join(' ') + '"/>'
      }
      at.forEach((p, i) => { html += '<circle class="dot" data-point="' + i + '" cx="' + p[0] + '" cy="' + p[1] + '" r="7"/>' })
      const label = document.createElement('span')
      label.textContent = shape.label
      html += '<text class="name" x="' + mid[0] + '" y="' + (mid[1] - (shape.type === 'line' ? 14 : 0)) + '">' + label.innerHTML + '</text></g>'
    })
    svg.innerHTML = html
  }

  const here = (e) => { const box = svg.getBoundingClientRect(); return [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height] }
  svg.addEventListener('pointerdown', (e) => {
    const group = e.target.closest('[data-shape]')
    if (!group || e.button !== 0) return
    const shape = list[+group.dataset.shape]
    const index = e.target.dataset.point === undefined ? -1 : +e.target.dataset.point
    drag = { shape, index, start: here(e), from: shape.points.map((p) => [...p]) }
    svg.setPointerCapture(e.pointerId)
    e.preventDefault()
  })
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return
    const [x, y] = here(e)
    if (drag.index >= 0) drag.shape.points[drag.index] = [round(x), round(y)]
    else {
      // The whole shape moves, and stops as one piece at the edge of the picture.
      let dx = x - drag.start[0], dy = y - drag.start[1]
      for (const p of drag.from) { dx = Math.min(1 - p[0], Math.max(-p[0], dx)); dy = Math.min(1 - p[1], Math.max(-p[1], dy)) }
      drag.shape.points = drag.from.map((p) => [round(p[0] + dx), round(p[1] + dy)])
    }
    draw()
  })
  const drop = () => {
    if (!drag) return
    const { shape, from } = drag
    drag = null
    if (JSON.stringify(from) !== JSON.stringify(shape.points)) onChange(shape.name, shape.points)
  }
  svg.addEventListener('pointerup', drop)
  svg.addEventListener('pointercancel', drop)
  // An area gets a corner with a double click on its edge and loses one with a double click on the corner.
  svg.addEventListener('dblclick', (e) => {
    const group = e.target.closest('[data-shape]')
    const shape = group && list[+group.dataset.shape]
    if (!shape || shape.type !== 'area') return
    if (e.target.dataset.point !== undefined) {
      if (shape.points.length <= 3) return
      shape.points.splice(+e.target.dataset.point, 1)
    } else {
      if (shape.points.length >= 16) return
      const [x, y] = here(e)
      // The new corner goes into the edge it is nearest to.
      let best = 0, least = Infinity
      shape.points.forEach((a, i) => {
        const b = shape.points[(i + 1) % shape.points.length]
        const t = Math.min(1, Math.max(0, ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1)))
        const d = Math.hypot(x - (a[0] + t * (b[0] - a[0])), y - (a[1] + t * (b[1] - a[1])))
        if (d < least) { least = d; best = i + 1 }
      })
      shape.points.splice(best, 0, [round(x), round(y)])
    }
    draw()
    onChange(shape.name, shape.points)
  })
  new ResizeObserver(() => { if (!svg.hidden && !drag) draw() }).observe(pane)
  video.addEventListener('loadedmetadata', () => { if (!svg.hidden) draw() })
  video.addEventListener('resize', () => { if (!svg.hidden) draw() })

  return {
    show(next) {
      if (drag) return
      list = next.map((shape) => ({ ...shape, points: shape.points.map((p) => [...p]) }))
      draw()
    },
  }
}
