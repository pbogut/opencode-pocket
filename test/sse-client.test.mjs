import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { test } from "bun:test"
import { SSEClient, sseEvent } from "../src/sse-client.mjs"

class FakeResponse extends EventEmitter {
  constructor(results = []) {
    super()
    this.results = results
    this.frames = []
    this.destroyed = false
    this.ended = false
  }

  write(frame) {
    this.frames.push(frame)
    return this.results.length ? this.results.shift() : true
  }

  destroy() {
    this.destroyed = true
  }

  end() {
    this.ended = true
  }
}

test("SSE events use named JSON frames", () => {
  assert.equal(sseEvent("state", { connected: true }), "event: state\ndata: {\"connected\":true}\n\n")
})

test("SSE client flushes one pending frame after backpressure clears", () => {
  const response = new FakeResponse([false, true])
  const client = new SSEClient(response)

  assert.equal(client.write("first"), true)
  assert.equal(client.write("latest"), true)
  assert.deepEqual(response.frames, ["first"])

  response.emit("drain")
  assert.deepEqual(response.frames, ["first", "latest"])
  assert.equal(response.destroyed, false)
})

test("SSE client preserves bursts in order and pauses again on a second blocked write", () => {
  const response = new FakeResponse([false, false, true])
  const client = new SSEClient(response)
  client.write("snapshot")
  client.write("status")
  client.write("delta")
  client.write("done")
  response.emit("drain")
  assert.deepEqual(response.frames, ["snapshot", "status"])
  response.emit("drain")
  assert.deepEqual(response.frames, ["snapshot", "status", "delta", "done"])
  assert.equal(response.destroyed, false)
  client.end()
  assert.equal(response.listenerCount("drain"), 0)
})

test("SSE client bounds an undrained backlog", () => {
  const response = new FakeResponse([false])
  let closed = 0
  const client = new SSEClient(response, () => { closed += 1 })

  client.write("first")
  client.write("second")
  assert.equal(client.write("x".repeat(8 * 1024 * 1024)), false)
  assert.equal(response.destroyed, true)
  assert.equal(closed, 1)

  response.emit("drain")
  assert.deepEqual(response.frames, ["first"])
  assert.equal(client.destroy(), false)
  assert.equal(closed, 1)
})
