import { test } from "bun:test"
import assert from "node:assert/strict"
import { OpenCodeBridge } from "../src/opencode.mjs"

const waitFor = async (fn) => {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (fn()) return
    await Bun.sleep(20)
  }
  throw new Error("Timed out waiting for condition")
}

test("bridge performs the OpenCode 2.0 control loop", async () => {
  const calls = []
  const streams = new Set()
  const session = { id: "ses_1", title: "Demo", location: { directory: "/work/demo" }, time: { created: 1 } }
  const form = { id: "frm_1", sessionID: "ses_1", title: "Pick", fields: [{ key: "choice", type: "string", options: [{ value: "a", label: "A" }] }] }
  let sessions = [session]
  const fake = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const body = req.method === "POST" ? await req.json().catch(() => ({})) : undefined
      calls.push({ path: url.pathname, query: url.searchParams, body, method: req.method })
      const p = url.pathname
      if (p === "/api/info") return Response.json({ version: "2.0.29", pid: 1, urls: [] })
      if (p === "/api/session" && req.method === "GET") return Response.json({ data: sessions, cursor: {} })
      if (p === "/api/session" && req.method === "POST") return Response.json({ data: { ...session, id: "ses_new" } })
      if (p === "/api/session/active") return Response.json({ data: { ses_1: { type: "running" } } })
      if (p === "/api/session/ses_1") return Response.json({ data: sessions[0] })
      if (p === "/api/form") return Response.json({ data: [form] })
      if (p === "/api/permission/request") return Response.json({ data: [{ id: "per_1", sessionID: "ses_1", action: "bash", resources: ["pwd"] }] })
      if (p === "/api/agent") return Response.json({ data: [
        { id: "build", name: "Build", mode: "primary", model: { providerID: "openai", id: "model" } },
        { id: "explore", mode: "subagent" }, { id: "hidden", mode: "primary", hidden: true },
      ] })
      if (p === "/api/model") return Response.json({ data: [
        { id: "model", providerID: "openai", name: "Model", enabled: true, capabilities: { input: ["text", "image"] }, variants: [{ id: "high" }], limit: { context: 200000 }, settings: { apiKey: "secret" } },
      ] })
      if (p === "/api/provider") return Response.json({ data: [{ id: "openai", name: "OpenAI", settings: { apiKey: "secret" } }] })
      if (p === "/api/session/ses_1/message") return Response.json({ data: [
        { id: "msg_a", type: "assistant", time: { created: 123 }, content: [{ type: "text", text: "Working" }], snapshot: { files: ["app.js"] } },
        { id: "msg_u", type: "user", text: "Update the app" },
      ], cursor: {} })
      if (p === "/api/session/ses_1/diff") return Response.json({ data: [{ file: "app.js", status: "modified", additions: 1, patch: "+new" }] })
      if (p === "/api/event") return new Response(new ReadableStream({
        start(controller) { streams.add(controller); controller.enqueue(new TextEncoder().encode('data: {"type":"server.connected","data":{}}\n\n')) },
        cancel() { streams.clear() },
      }), { headers: { "Content-Type": "text/event-stream" } })
      if (p.startsWith("/api/session/ses_1/")) return new Response(null, { status: 204 })
      return Response.json({ error: p }, { status: 404 })
    },
  })
  const bridge = new OpenCodeBridge({ openCodeUrl: fake.url.origin, openCodeDirectory: "/work/demo" })
  const emit = (event) => { for (const stream of streams) stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)) }
  try {
    await bridge.start()
    await waitFor(() => bridge.connected && streams.size > 0)
    assert.equal(bridge.snapshot().sessions[0].directory, "/work/demo")
    assert.equal(bridge.snapshot().sessions[0].status.type, "busy")
    assert.equal(bridge.questions.get("frm_1").fields[0].key, "choice")
    sessions = [{ ...session, title: "Renamed" }]
    emit({ type: "session.renamed", data: { sessionID: "ses_1", title: "Renamed" } })
    await waitFor(() => bridge.sessions.get("ses_1").title === "Renamed")
    assert.equal((await bridge.listMessages("ses_1"))[1].parts[0].text, "Working")
    assert.equal((await bridge.listChangeTurns("ses_1"))[0].messageId, "msg_u")
    assert.equal((await bridge.getMessageDiff("ses_1", "msg_u"))[0].patch, "+new")
    assert.equal(calls.find((call) => call.path.endsWith("/diff")).query.get("from"), "msg_u")
    assert.equal((await bridge.listAgents("ses_1"))[0].name, "build")
    const models = await bridge.listModels("ses_1")
    assert.equal(models[0].supportsImages, true)
    assert.deepEqual(models[0].variants, ["high"])
    assert.equal(JSON.stringify(models).includes("secret"), false)
    assert.equal(calls.find((call) => call.path === "/api/model").query.get("location[directory]"), "/work/demo")
    assert.equal((await bridge.createSession("/other")).id, "ses_new")
    assert.deepEqual(calls.find((call) => call.path === "/api/session" && call.method === "POST").body, { location: { directory: "/other" } })
    await bridge.replyQuestion("frm_1", { choice: "a" })
    assert.deepEqual(calls.find((call) => call.path.endsWith("/form/frm_1/reply")).body, { answer: { choice: "a" } })
    emit({ id: "evt_permission", type: "permission.asked", data: { id: "per_live", sessionID: "ses_1", action: "bash", resources: ["pwd"] } })
    await waitFor(() => bridge.permissions.has("per_live"))
    assert.equal(bridge.permissions.has("evt_permission"), false)
    await bridge.replyPermission("ses_1", "per_live", "once")
    assert.deepEqual(calls.find((call) => call.path.endsWith("/permission/per_live/reply")).body, { decision: "once" })
    await bridge.sendMessage("ses_1", "Continue", "build", [{ mime: "image/png", filename: "shot.png", url: "data:image/png;base64,AAAA" }], { providerID: "openai", modelID: "model", variant: "high" })
    assert.deepEqual(calls.find((call) => call.path === "/api/session/ses_1/model").body, { model: { providerID: "openai", id: "model", variant: "high" } })
    assert.deepEqual(calls.find((call) => call.path.endsWith("/prompt")).body, { text: "Continue", files: [{ mime: "image/png", name: "shot.png", data: "AAAA", source: { type: "inline" } }] })
    await bridge.abortSession("ses_1")
    assert.equal(calls.find((call) => call.path.endsWith("/interrupt")).query.get("resume"), "false")
    for (const stream of [...streams]) stream.close()
    streams.clear()
    sessions = [{ ...session, title: "Changed while offline" }]
    await waitFor(() => bridge.sessions.get("ses_1")?.title === "Changed while offline" && bridge.connected)
  } finally {
    bridge.stop()
    fake.stop(true)
  }
})
