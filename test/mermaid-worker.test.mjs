import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createContext, runInContext } from "node:vm"
import { test } from "bun:test"
import { publicAssets } from "../src/public-assets.mjs"

// Exercise the exact standalone browser files without a DOM or a network.
test("the offline worker renders Mermaid diagrams and recovers after a syntax error", async () => {
  const replies = []
  const self = { postMessage: (data) => replies.push(data) }
  const context = createContext({ self, importScripts: load })
  function load(path) {
    const file = publicAssets.get(path.slice(1))
    runInContext(readFileSync(file, "utf8"), context)
  }
  load("/mermaid-worker.js")
  const draw = async (text, dark = true) => {
    await self.onmessage({ data: { text, dark, width: 320 } })
    return replies.shift()
  }
  const flow = "flowchart TD\n  A[Start] --> B{More increments?}\n  B -->|Yes| A\n  B -->|No| C[Done]"
  const chart = await draw(flow)
  assert.ok(chart.width > 0 && chart.height > 0)
  assert.match(chart.svg, /^<svg /)
  assert.match(chart.svg, /More increments/)
  assert.match(chart.svg, /Yes/)
  assert.notEqual((await draw(flow, false)).svg, chart.svg)
  assert.equal(await draw("flowchart TD\nA -->"), null)
  const sequence = "sequenceDiagram\nAlice->>Bob: Hello"
  for (const dark of [true, false]) {
    const config = `---\nconfig:\n  theme: ${dark ? "default" : "dark"}\n  themeVariables:\n    actorTextColor: "#abcdef"\n---\n`
    const { svg } = await draw(sequence, dark)
    assert.match(svg, /Hello/)
    assert.ok((await draw(config + sequence, dark)).svg === svg, "front matter must respect the device palette")
  }
  assert.match((await draw("stateDiagram-v2\n[*] --> Ready")).svg, /Ready/)
})
