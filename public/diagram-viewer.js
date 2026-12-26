const maxZoom = 16
const zoomStep = 1.5

// Keep the point under the fingers in place as their midpoint moves.
export function diagramMotion(bounds, zoom, from, to, factor) {
  const next = Math.max(1, Math.min(maxZoom, zoom * factor))
  return {
    zoom: next,
    left: to.x - (from.x - bounds.left) * next / zoom,
    top: to.y - (from.y - bounds.top) * next / zoom,
  }
}

function gesture([a, b = a]) {
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
  }
}

export function showDiagramViewer(view, preview, text) {
  const dialog = document.createElement("dialog")
  dialog.className = "diagram-viewer"
  dialog.setAttribute("aria-label", "Mermaid diagram")
  dialog.innerHTML = `
    <div class="diagram-tools">
      <button type="button" class="button" data-source>Source</button>
      <div data-zoom-controls>
        <button type="button" class="button" data-out aria-label="Zoom out">−</button>
        <button type="button" class="button" data-fit>Fit</button>
        <button type="button" class="button" data-in aria-label="Zoom in">+</button>
      </div>
      <button type="button" class="button" data-cancel-dialog autofocus>Close</button>
    </div>
    <div class="diagram-stage" tabindex="0"></div>
    <pre tabindex="0" hidden><code></code></pre>`
  const stage = dialog.querySelector(".diagram-stage")
  const image = preview.cloneNode()
  const source = dialog.querySelector("pre")
  const toggle = dialog.querySelector("[data-source]")
  const controls = dialog.querySelector("[data-zoom-controls]")
  const zoomIn = dialog.querySelector("[data-in]")
  const zoomOut = dialog.querySelector("[data-out]")
  const fit = dialog.querySelector("[data-fit]")
  source.querySelector("code").textContent = text
  stage.append(image)
  let zoom = 1
  const pointers = new Map()

  function move(from, to, factor) {
    const next = diagramMotion(image.getBoundingClientRect(), zoom, from, to, factor)
    if (zoom !== next.zoom) {
      zoom = next.zoom
      stage.style.setProperty("--zoom", zoom)
      zoomOut.disabled = fit.disabled = zoom === 1
      zoomIn.disabled = zoom === maxZoom
    }
    // Let native scrolling clamp the edges, including when a dimension fits.
    const bounds = image.getBoundingClientRect()
    stage.scrollBy(bounds.left - next.left, bounds.top - next.top)
  }

  function zoomBy(factor) {
    const bounds = stage.getBoundingClientRect()
    const center = { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
    move(center, center, factor)
  }

  zoomOut.disabled = fit.disabled = true
  zoomIn.onclick = () => zoomBy(zoomStep)
  zoomOut.onclick = () => zoomBy(1 / zoomStep)
  fit.onclick = () => zoomBy(1 / zoom)
  toggle.onclick = () => {
    source.hidden = !source.hidden
    toggle.textContent = source.hidden ? "Source" : "Diagram"
    controls.hidden = !source.hidden
  }
  stage.onpointerdown = (event) => {
    if (event.button !== 0 || pointers.size >= 2) return
    stage.setPointerCapture(event.pointerId)
    pointers.set(event.pointerId, event)
  }
  stage.onpointermove = (event) => {
    if (!pointers.has(event.pointerId)) return
    const from = gesture(pointers.values())
    pointers.set(event.pointerId, event)
    const to = gesture(pointers.values())
    move(from, to, to.distance / from.distance)
  }
  stage.onlostpointercapture = (event) => pointers.delete(event.pointerId)
  dialog.onclose = () => dialog.remove()
  view.append(dialog)
  dialog.showModal()
  return dialog
}
