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

test("slow refreshes do not undo live status transitions or resurrect answered permissions", async () => {
  const bridge = new OpenCodeBridge({})
  bridge.sessions.set("ses_1", { id: "ses_1" })
  let resolveActive
  let resolvePermissions
  bridge.request = async (path) => {
    if (path.includes("/session?")) return { data: [{ id: "ses_1" }], cursor: {} }
    if (path === "/api/session/active") return new Promise((resolve) => { resolveActive = resolve })
    if (path === "/api/form") return { data: [] }
    if (path === "/api/permission/request") return new Promise((resolve) => { resolvePermissions = resolve })
    return { data: { id: "ses_1" } }
  }
  const pending = bridge.refresh()
  bridge.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_1" } })
  resolveActive({ data: {} })
  while (!resolvePermissions) await Bun.sleep(0)
  bridge.handleEvent({ type: "permission.replied", data: { requestID: "per_1", sessionID: "ses_1" } })
  resolvePermissions({ data: [{ id: "per_1", sessionID: "ses_1" }] })
  await pending
  assert.equal(bridge.statuses.get("ses_1").type, "busy")
  assert.equal(bridge.permissions.has("per_1"), false)
})

test("archive and restore events update the session immediately and supersede stale metadata", async () => {
  const bridge = new OpenCodeBridge({})
  const session = { id: "ses_1", time: { created: 1, updated: 2 } }
  bridge.sessions.set(session.id, session)
  const states = []
  bridge.on("state", (state) => states.push(state.sessions[0].time.archived))
  let resolve
  bridge.request = () => new Promise((done) => { resolve = done })
  bridge.handleEvent({ type: "session.archived", created: 3, data: { sessionID: session.id } })
  assert.deepEqual(bridge.sessions.get(session.id).time, { created: 1, updated: 2, archived: 3 })
  bridge.handleEvent({ type: "session.unarchived", created: 4, data: { sessionID: session.id } })
  assert.deepEqual(states, [3, undefined])
  bridge.request = async () => ({ data: session })
  resolve({ data: { ...session, time: { archived: 3 } } })
  await bridge.refreshSession(session.id)
  assert.deepEqual(states, [3, undefined, undefined])
})

test("an unsupported archive request leaves the session visible", async () => {
  const bridge = new OpenCodeBridge({})
  const session = { id: "ses_1", title: "Keep me" }
  bridge.sessions.set(session.id, session)
  bridge.request = async (path, options) => options?.method === "PATCH" ? null : { data: session }
  await assert.rejects(bridge.archiveSession(session.id), /did not confirm/)
  assert.equal(bridge.snapshot().sessions[0].title, session.title)
  assert.equal(bridge.snapshot().sessions[0].time?.archived, undefined)
})

test("a session deleted during its metadata read cannot reappear", async () => {
  const bridge = new OpenCodeBridge({})
  let resolve
  bridge.request = () => new Promise((done) => { resolve = done })
  const pending = bridge.refreshSession("ses_1")
  bridge.handleEvent({ type: "session.deleted", data: { sessionID: "ses_1" } })
  resolve({ data: { id: "ses_1" } })
  await pending
  assert.equal(bridge.sessions.has("ses_1"), false)
})

test("a provider step leaves retry state and execution completion refreshes session metadata", async () => {
  const bridge = new OpenCodeBridge({})
  bridge.sessions.set("ses_1", { id: "ses_1" })
  bridge.request = async () => ({ data: { id: "ses_1", cost: 1.25, outcome: "succeeded" } })
  bridge.handleEvent({ type: "session.retry.scheduled", data: { sessionID: "ses_1", attempt: 1 } })
  assert.equal(bridge.statuses.get("ses_1").type, "retry")
  bridge.handleEvent({ type: "session.step.started", data: { sessionID: "ses_1" } })
  assert.equal(bridge.statuses.get("ses_1").type, "busy")
  bridge.handleEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } })
  await bridge.refreshSession("ses_1")
  assert.equal(bridge.sessions.get("ses_1").cost, 1.25)
})
