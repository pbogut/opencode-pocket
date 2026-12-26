import { test } from "bun:test"
import assert from "node:assert/strict"
import { diagramMotion } from "../public/diagram-viewer.js"

test("a pinch keeps the same diagram point under the moving midpoint", () => {
  const bounds = { left: 20, top: -50 }
  const from = { x: 120, y: 180 }
  const to = { x: 90, y: 210 }
  const result = diagramMotion(bounds, 1, from, to, 2)
  assert.deepEqual(result, { zoom: 2, left: -110, top: -250 })
  assert.deepEqual(diagramMotion(result, 2, to, from, .5), { ...bounds, zoom: 1 })
})

test("a drag translates the diagram even when zoom reaches a limit", () => {
  const bounds = { left: -35, top: -60 }
  const from = { x: 80, y: 75 }
  const to = { x: 100, y: 50 }
  for (const [zoom, factor] of [[2, 1], [1, .5], [16, 2]]) {
    assert.deepEqual(diagramMotion(bounds, zoom, from, to, factor), { zoom, left: -15, top: -85 })
  }
})
