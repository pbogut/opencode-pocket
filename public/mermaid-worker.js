importScripts("/mermaid.min.js")

mermaid.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  secure: ["theme", "themeVariables"],
  linkSchemes: [],
  output: { cssVariables: false },
  flowchart: { wrappingWidth: 180, rankSpacing: 32 },
})

self.onmessage = async ({ data: { text, dark, width: availableWidth } }) => {
  try {
    const { svg, width, height, diagramType } = await mermaid.render("diagram", text, {
      availableWidth,
      config: { theme: dark ? "dark" : "default" },
    })
    self.postMessage({ svg, width, height, diagramType })
  } catch {
    // Syntax errors and Mermaid's resource limits leave the source visible.
    self.postMessage(null)
  }
}
