import { test } from "bun:test"
import assert from "node:assert/strict"
import { normalizeEvent, OpenCodeBridge, queryWithDirectory } from "../src/opencode.mjs"

test("directory routing preserves existing query params", () => {
  assert.equal(queryWithDirectory("/api/session?limit=20", "/tmp/project"), "/api/session?limit=20&directory=%2Ftmp%2Fproject")
})

test("forms and permission events expose request and session identities", () => {
  const form = { id: "frm_1", sessionID: "ses_1", title: "Pick", fields: [] }
  assert.equal(normalizeEvent({ type: "form.created", data: { form } }).request, form)
  const event = normalizeEvent({ id: "evt_1", type: "permission.asked", data: { id: "per_1", sessionID: "ses_1", action: "bash", resources: ["pwd"] } })
  assert.equal(event.requestId, "per_1")
  assert.equal(event.sessionId, "ses_1")
  assert.equal(event.request.permission, "bash")
  assert.equal(event.request.id, "per_1")
  assert.deepEqual(event.request.patterns, ["pwd"])
})

test("execution outcomes emit completion only on success", () => {
  for (const outcome of ["succeeded", "failed", "interrupted"]) {
    const bridge = new OpenCodeBridge({})
    bridge.sessions.set("ses_1", { id: "ses_1" })
    const events = []
    bridge.on("event", (event) => events.push(event))
    bridge.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_1" } })
    bridge.handleEvent({ type: `session.execution.${outcome}`, data: { sessionID: "ses_1" } })
    bridge.handleEvent({ type: `session.execution.${outcome}`, data: { sessionID: "ses_1" } })
    assert.equal(events.filter((event) => event.type === "session.completed").length, outcome === "succeeded" ? 1 : 0)
  }
})

test("state-changing events publish updated state before the event", () => {
  const bridge = new OpenCodeBridge({})
  bridge.sessions.set("ses_1", { id: "ses_1" })
  const order = []
  bridge.on("state", (state) => { order.push("state"); assert.equal(state.questions[0]?.id, "frm_1") })
  bridge.on("event", () => order.push("event"))
  bridge.handleEvent({ type: "form.created", data: { form: { id: "frm_1", sessionID: "ses_1", fields: [] } } })
  assert.deepEqual(order, ["state", "event"])
})

test("stream fragments refresh conversations without republishing unchanged state", () => {
  const bridge = new OpenCodeBridge({})
  bridge.sessions.set("ses_1", { id: "ses_1" })
  let states = 0
  let messages = 0
  bridge.on("state", () => states++)
  bridge.on("event", (event) => { if (event.type === "message.updated") messages++ })
  bridge.handleEvent({ type: "session.text.delta", data: { sessionID: "ses_1", delta: "hello" } })
  assert.equal(states, 0)
  assert.equal(messages, 1)
})

test("session collection follows cursors without retaining first-page ordering", async () => {
  const bridge = new OpenCodeBridge({})
  const paths = []
  bridge.request = async (path) => {
    paths.push(path)
    return paths.length === 1 ? { data: [{ id: "a" }], cursor: { next: "opaque" } } : { data: [{ id: "b" }], cursor: {} }
  }
  assert.deepEqual(await bridge.pages("/api/session?order=desc"), [{ id: "a" }, { id: "b" }])
  assert.equal(paths[1], "/api/session?cursor=opaque")
})
