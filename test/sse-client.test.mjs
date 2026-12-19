import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { test } from "bun:test"
import { SSEClient, StateClient, indexState, messagePatch, sseEvent } from "../src/sse-client.mjs"
import { applyMessagePatch, applyStatePatch, indexSessions } from "../public/event-stream.js"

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

test("message patches append only new text and reconcile parts, metadata, ordering and removals", () => {
  const tool = { type: "tool", state: { output: "x".repeat(200000) } }
  const text = { type: "text", text: "hello" }
  const a = { info: { id: "a" }, parts: [tool, text] }
  const b = { info: { id: "b" }, parts: [text] }
  let messages = [a]
  for (const next of [
    [{ ...a, parts: [tool, { ...text, text: "hello world" }] }],
    [b, { info: { ...a.info, cost: 1 }, parts: [tool, text, { type: "patch" }] }],
    [{ ...a, parts: [tool] }],
    [],
  ]) {
    const frame = messagePatch(messages, next)
    assert.ok(frame.length < 300)
    if (messages[0] === a) assert.match(frame, /"append":\[\[1," world"\]\]/)
    messages = applyMessagePatch(messages, JSON.parse(frame.split("data: ")[1]))
    assert.deepEqual(messages, next)
    assert.equal(messagePatch(messages, next), "")
  }
})

test("a slow message client gets one patch with every missed token", () => {
  const response = new FakeResponse([false])
  const client = new StateClient(response)
  const messages = (text) => [{ info: { id: "m" }, parts: [{ type: "text", text }] }]
  client.sendMessages(messages("a"))
  for (let i = 1; i <= 1500; i++) client.sendMessages(messages("a" + "b".repeat(i)))
  response.emit("drain")
  assert.equal(response.frames.length, 2)
  const patch = JSON.parse(response.frames[1].split("data: ")[1])
  assert.deepEqual(applyMessagePatch(messages("a"), patch), messages("a" + "b".repeat(1500)))
  assert.equal(client.closed, false)
})

test("one socket coalesces state and messages independently and drops a queued conversation after switching", () => {
  const response = new FakeResponse([false, false])
  const client = new StateClient(response)
  client.incremental = true
  const old = [{ info: { id: "shared" }, parts: [{ type: "text", text: "old" }] }]
  const current = [{ info: { id: "shared" }, parts: [{ type: "text", text: "new" }] }]
  const stream = (rows) => ({ subscribe: (peer) => peer.sendMessages(rows), unsubscribe() {} })
  client.sendState(indexState({ sessions: [] }))
  client.watch(1, stream(old))
  client.sendState(indexState({ sessions: [{ instanceId: "a", id: "s" }] }))
  client.watch(3, stream(current))
  client.watch(2, stream(old))
  response.emit("drain")
  response.emit("drain")
  assert.equal(response.frames.length, 3)
  assert.match(response.frames[1], /^event: state-patch/)
  assert.equal(response.frames[2], sseEvent("messages", { generation: 3, messages: current }))
  client.sendMessages(old)
  assert.match(response.frames[3], /^event: message-patch\ndata: {"generation":3,/)
  client.watch(4, null)
  assert.equal(client.subscription.stream, null)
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
