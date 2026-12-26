import { showDiagramViewer } from "./diagram-viewer.js"

const dark = matchMedia("(prefers-color-scheme: dark)")
let worker
let queue = Promise.resolve()

function source(figure) {
  return figure.querySelector("code").textContent
}

// Keep layout off the UI thread. Run one job at a time so an expensive chart
// can be stopped without losing other replies waiting for the worker.
function layout(text, width, isDark) {
  return new Promise((resolve, reject) => {
    worker ??= new Worker("/mermaid-worker.js")
    const timer = setTimeout(reject, 10_000)
    worker.onerror = () => {
      clearTimeout(timer)
      reject()
    }
    worker.onmessage = ({ data }) => {
      clearTimeout(timer)
      resolve(data)
    }
    worker.postMessage({ text, width, dark: isDark })
  })
}

function schedule(figure) {
  queue = queue.then(async () => {
    if (!figure.isConnected) return
    const previous = figure.querySelector("img")
    const width = Number(previous?.dataset.layoutWidth) || figure.clientWidth
    const isDark = dark.matches
    if (previous?.hasAttribute("data-dark") === isDark) return
    const result = await layout(source(figure), width, isDark)
    if (!result || !figure.isConnected) return
    // Treat assistant-provided SVG as an image. Never insert it into the DOM
    // as markup or activate its links, scripts or external resources.
    const image = previous || new Image(Math.ceil(result.width), Math.ceil(result.height))
    image.dataset.layoutWidth = width
    image.toggleAttribute("data-dark", isDark)
    image.style.setProperty("--aspect", result.width / result.height)
    image.style.setProperty("--limit", `${result.width * 2}px`)
    image.alt = `Mermaid ${result.diagramType} diagram`
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.svg)}`
    if (previous) return
    const button = document.createElement("button")
    button.type = "button"
    button.className = "diagram-preview"
    button.setAttribute("aria-haspopup", "dialog")
    button.setAttribute("aria-label", `Expand ${image.alt}`)
    button.append(image)
    figure.prepend(button)
  }).catch(() => {
    worker?.terminate()
    worker = undefined
  })
}

export function openDiagram(view, figure) {
  const image = figure.querySelector("img")
  const dialog = showDiagramViewer(view, image, source(figure))
  // The device palette may have changed while the inline render was queued.
  if (image.hasAttribute("data-dark") !== dark.matches) schedule(dialog)
}

export function renderDiagrams(part, previous) {
  part.querySelectorAll(".mermaid-diagram").forEach((figure, index) => {
    const old = previous?.[index]
    // Reuse even an in-flight render when the next token replaces its part.
    if (old && source(old) === source(figure)) {
      figure.replaceWith(old)
    } else {
      schedule(figure)
    }
  })
}

dark.addEventListener("change", () => document.querySelectorAll(".diagram-viewer[open], .mermaid-diagram").forEach(schedule))
