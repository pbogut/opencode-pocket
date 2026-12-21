import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "bun:test"
import { parseSSE } from "../src/opencode.mjs"
import { applyMessagePatch } from "../public/event-stream.js"

test("one Pocket stream follows the latest conversation and repairs missed relay events", async () => {
  const sessions = [{ id: "a" }, { id: "b" }]
  const reads = []
  let text = "first"
  let emit
  const upstream = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const { pathname, searchParams } = new URL(request.url)
      if (pathname === "/api/info") return Response.json({ version: "2.0.29" })
      if (pathname === "/api/session") return Response.json({ data: sessions })
      if (pathname === "/api/session/b" && request.method === "PATCH") {
        assert.deepEqual(await request.json(), { archived: true })
        sessions[1].time = { archived: 123 }
        return new Response(null, { status: 204 })
      }
      if (pathname === "/api/session/b") return Response.json({ data: sessions[1] })
      if (pathname === "/api/event") {
        return new Response(new ReadableStream({
          start(controller) {
            emit = (type, data) => controller.enqueue(Buffer.from(`data: ${JSON.stringify({ type, data })}\n\n`))
            controller.enqueue(Buffer.from(": ready\n\n"))
          },
        }), { headers: { "Content-Type": "text/event-stream" } })
      }
      if (pathname.endsWith("/message")) {
        reads.push([pathname, searchParams.get("limit")])
        return Response.json({ data: [{ type: "assistant", id: "m", content: [{ type: "text", text }] }] })
      }
      return Response.json({ data: [] })
    },
  })
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const url = reservation.url.origin
  const port = reservation.port
  await reservation.stop(true)
  const directory = await mkdtemp(join(tmpdir(), "pocket-events-"))
  const child = Bun.spawn([process.execPath, "src/server.mjs"], {
    cwd: join(import.meta.dir, ".."),
    env: {
      HOST: "127.0.0.1", PORT: String(port), XDG_STATE_HOME: directory,
      OPENCODE_DISCOVERY: "false", OPENCODE_URL: upstream.url.origin,
    },
    stdout: "pipe",
  })
  const signal = AbortSignal.timeout(4000)
  try {
    const startup = await child.stdout.getReader().read()
    assert.match(new TextDecoder().decode(startup.value), /OpenCode Pocket:/)
    const legacy = parseSSE((await fetch(`${url}/api/events`, { signal })).body)
    assert.equal((await legacy.next()).value.streamId, undefined)
    await legacy.return()
    const events = parseSSE((await fetch(`${url}/api/events?incremental=1`, { signal })).body)
    async function until(matches) {
      while (true) {
        const { done, value } = await events.next()
        assert.equal(done, false, "SSE disconnected")
        if (matches(value)) return value
      }
    }
    const state = await until((value) => value.streamId)
    assert.equal(state.sessions.length, 2)
    if (!state.connected) await until((value) => value.connected)
    const subscribe = async (generation, sessionId) => {
      const instanceId = sessionId ? state.instances[0].id : ""
      const response = await fetch(`${url}/api/events/${state.streamId}/conversation`, {
        method: "PUT", body: JSON.stringify({ generation, instanceId, sessionId }), signal,
      })
      assert.equal(response.status, 200)
    }
    await subscribe(1, "a")
    assert.equal((await until((value) => value.messages)).generation, 1)
    await subscribe(3, "b")
    const baseline = await until((value) => value.messages)
    assert.equal(baseline.generation, 3)
    await subscribe(2, "a")
    const part = { assistantMessageID: "m", ordinal: 0 }
    emit("session.text.delta", { ...part, sessionID: "a", delta: "wrong" })
    emit("session.text.delta", { ...part, sessionID: "b", delta: "!" })
    const patch = await until((value) => value.changes)
    assert.equal(patch.generation, 3)
    assert.deepEqual(patch.changes, [{ id: "m", append: [[0, "!"]] }])
    const current = applyMessagePatch(baseline.messages, patch)
    text = "after a missed edit"
    emit("server.connected", {})
    const repair = await until((value) => value.changes)
    assert.equal(applyMessagePatch(current, repair)[0].parts[0].text, text)
    assert.deepEqual(reads, [
      ["/api/session/a/message", "120"], ["/api/session/b/message", "120"], ["/api/session/b/message", "120"],
    ])
    await subscribe(4, "")
    sessions[1].title = "renamed"
    emit("session.renamed", { sessionID: "b", title: "renamed" })
    const update = await until((value) => value.sessions)
    assert.deepEqual(update.sessions.map((session) => session.id), ["b"])
    assert.equal(update.sessions[0].title, "renamed")
    const archive = await fetch(`${url}/api/instances/${state.instances[0].id}/sessions/b/archive`, { method: "POST", signal })
    assert.equal(archive.status, 200)
    const archived = await until((value) => value.sessions?.some((session) => session.time?.archived))
    assert.deepEqual(archived.sessions.map((session) => [session.instanceId, session.id, session.time.archived]), [[state.instances[0].id, "b", 123]])
    assert.equal(archived.instances[0].sessionCount, 1)
    await events.return()
  } finally {
    child.kill()
    await child.exited
    await upstream.stop(true)
    await rm(directory, { recursive: true, force: true })
  }
})
