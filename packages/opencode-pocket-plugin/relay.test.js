import { test } from "bun:test"
import assert from "node:assert/strict"
import { relayRequest, startRelay } from "./relay.js"

test("single message reads use the session and message from the relay path", async () => {
  const client = { session: { message: { get: (input) => input } } }
  const url = new URL("http://localhost/api/session/ses_1/message/msg_2?sessionID=other")
  const result = await relayRequest({ client, location: {} }, "GET", url)
  assert.deepEqual(result, { data: { sessionID: "ses_1", messageID: "msg_2" } })
})

test("archive only updates the session named in the relay path", async () => {
  const updates = []
  const context = { location: {}, client: { session: { update(input) { updates.push(input) } } } }
  const url = new URL("http://localhost/api/session/ses_1")
  await relayRequest(context, "PATCH", url, { sessionID: "other", archived: true, title: "Ignored" })
  assert.deepEqual(updates, [{ sessionID: "ses_1", archived: true }])
  await assert.rejects(relayRequest(context, "PATCH", url, { title: "Ignored" }), /Unknown relay operation/)
})

test("relay uses the connected client, authenticates calls, and targets its own terminal", async () => {
  let session
  let listener
  const context = {
    location: { directory: "/project" },
    data: { listen(fn) { listener = fn; return () => { listener = null } } },
    client: {
      server: { info: async () => ({ version: "2.0.29", pid: 1 }) },
      session: { create: async (input) => ({ id: "ses_1", location: input.location }), active: async () => ({ ses_1: { type: "running" } }) },
    },
    ui: { router: { navigate(route) { session = route.sessionID } } },
  }
  const relay = await startRelay(context, "test-token")
  const headers = { Authorization: `Basic ${Buffer.from("opencode:test-token").toString("base64")}` }
  try {
    assert.equal((await fetch(`${relay.url}/api/info`)).status, 401)
    assert.equal((await (await fetch(`${relay.url}/api/info`, { headers })).json()).version, "2.0.29")
    const created = await fetch(`${relay.url}/api/session`, { headers, method: "POST", body: JSON.stringify({ location: { directory: "/other" } }) })
    assert.deepEqual(await created.json(), { data: { id: "ses_1", location: { directory: "/other" } } })
    await fetch(`${relay.url}/pocket/select`, { headers, method: "POST", body: JSON.stringify({ sessionId: "ses_target" }) })
    assert.equal(session, "ses_target")
    const controller = new AbortController()
    const response = await fetch(`${relay.url}/api/event`, { headers, signal: controller.signal })
    const reader = response.body.getReader()
    await reader.read()
    listener({ details: { type: "session.text.delta", data: { sessionID: "ses_1", delta: "hello" } } })
    assert.match(new TextDecoder().decode((await reader.read()).value), /hello/)
    const output = "x".repeat(1_900_000)
    listener({ details: { type: "session.tool.success", data: { sessionID: "ses_1", output } } })
    listener({ details: { type: "session.execution.succeeded", data: { sessionID: "ses_1" } } })
    let burst = ""
    while (!burst.includes("session.execution.succeeded")) {
      const { done, value } = await reader.read()
      assert.equal(done, false)
      burst += new TextDecoder().decode(value)
    }
    assert.ok(burst.includes(output))
    controller.abort()
  } finally {
    relay.close()
  }
  assert.equal(listener, null)
})
