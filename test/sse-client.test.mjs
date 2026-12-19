import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { test } from "bun:test"
import { SSEClient, StateClient, indexState, sseEvent } from "../src/sse-client.mjs"
import { applyStatePatch, indexSessions } from "../public/event-stream.js"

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

test("state patches coalesce against the delivered baseline and preserve instance identity", () => {
  const response = new FakeResponse([false])
  const client = new StateClient(response)
  client.incremental = true
  const a = { instanceId: "a", id: "shared", title: "before" }
  const b = { instanceId: "b", id: "shared" }
  const stable = { instanceId: "c", id: "shared", title: "x".repeat(10000) }
  const initial = { instances: [], sessions: [a, b, stable], permissions: [{ id: "perm" }] }
  const final = {
    instances: [{ id: "a" }], permissions: [],
    sessions: [{ ...a, title: "after", time: { updated: 5 } }, { ...a, id: "new", time: { updated: 1 } }, stable],
  }
  client.sendState(indexState(initial))
  client.sendState(indexState({ ...initial, sessions: [stable] }))
  client.write(sseEvent("agent-event", { type: "session.completed" }))
  client.sendState(indexState(final))
  response.emit("drain")
  client.sendState(indexState(structuredClone(final)))
  assert.equal(response.frames.length, 3)
  assert.equal(response.frames[0], sseEvent("state", initial))
  assert.match(response.frames[1], /^event: state-patch/)
  assert.ok(response.frames[1].length < 400)
  const patch = JSON.parse(response.frames[1].split("data: ")[1])
  const index = indexSessions(initial.sessions)
  assert.deepEqual(applyStatePatch(initial, index, patch), final)
  assert.equal(index.size, 3)
  assert.match(response.frames[2], /session.completed/)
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
