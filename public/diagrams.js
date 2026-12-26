const dark = matchMedia("(prefers-color-scheme: dark)")
let worker
let queue = Promise.resolve()

function source(figure) {
  return figure.querySelector("code").textContent
}

// Keep layout off the UI thread. Run one job at a time so an expensive chart
// can be stopped without losing other replies waiting for the worker.
function layout(text, width) {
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
    worker.postMessage({ text, width, dark: dark.matches })
  })
}

function schedule(figure) {
  queue = queue.then(async () => {
    if (!figure.isConnected) return
    const result = await layout(source(figure), figure.clientWidth)
    if (!result || !figure.isConnected) return
    // Treat assistant-provided SVG as an image. Never insert it into the DOM
    // as markup or activate its links, scripts or external resources.
    const image = new Image(Math.ceil(result.width), Math.ceil(result.height))
    image.alt = `Mermaid ${result.diagramType} diagram`
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.svg)}`
    figure.querySelector("img")?.remove()
    figure.prepend(image)
  }).catch(() => {
    worker?.terminate()
    worker = undefined
  })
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

dark.addEventListener("change", () => document.querySelectorAll(".mermaid-diagram").forEach(schedule))
