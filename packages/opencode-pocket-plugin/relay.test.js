import { test } from "bun:test"
import assert from "node:assert/strict"
import { startRelay } from "./relay.js"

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
    controller.abort()
  } finally {
    relay.close()
  }
  assert.equal(listener, null)
})
