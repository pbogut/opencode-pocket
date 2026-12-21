import assert from "node:assert/strict"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "bun:test"
import { HexDictation } from "../src/hex.mjs"

test("Hex discovery ignores missing, incompatible and insecure registrations", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hex-discovery-"))
  try {
    const file = join(dir, "local-api.json")
    const hex = new HexDictation(file)
    const registration = { token: "secret", pid: process.pid, port: 1234, apiVersion: "2" }
    assert.equal(await hex.start(), null)
    for (const fields of [{ apiVersion: "3" }, { port: "1234/other" }, { pid: -1 }, { token: "" }]) {
      await writeFile(file, JSON.stringify({ ...registration, ...fields }), { mode: 0o600 })
      assert.equal(await hex.available(), false)
      assert.equal(await hex.start(), null)
    }
    await writeFile(file, JSON.stringify(registration))
    await chmod(file, 0o644)
    assert.equal(await hex.start(), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("Pocket streams private audio to the running Hex and returns revisions only to the caller", async () => {
  let emit
  let busy = true
  let cancelled = 0
  let fail = false
  const audio = new Uint8Array([0, 1, 2, 3])
  const fake = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const { pathname, search } = new URL(req.url)
      assert.equal(search, "")
      assert.equal(req.headers.get("authorization"), "Bearer secret")
      if (pathname === "/capabilities") return Response.json({ streams: true, serviceCapture: true })
      if (pathname === "/streams") {
        assert.deepEqual(await req.json(), { sampleRate: 16000, sampleFormat: "s16le" })
        if (busy) return Response.json({ code: "stream-busy" }, { status: 409 })
        return Response.json({ id: 47, ownerToken: "private" }, { status: 201 })
      }
      assert.equal(req.headers.get("x-hex-stream-token"), "private")
      if (pathname === "/streams/47/events") {
        return new Response(new ReadableStream({
          start(controller) {
            emit = (data) => controller.enqueue(Buffer.from(`data: ${JSON.stringify(data)}\n\n`))
            emit({ type: "partial", segment: 0, stable: "Hello", tentative: " ear" })
          },
        }), { headers: { "Content-Type": "text/event-stream" } })
      }
      if (pathname === "/streams/47/audio") {
        assert.equal(req.headers.get("content-type"), "application/octet-stream")
        assert.equal(req.headers.get("content-length"), String(audio.length))
        assert.deepEqual(new Uint8Array(await req.arrayBuffer()), audio)
        if (fail) return Response.json({ error: "private information" }, { status: 503 })
      } else if (pathname === "/streams/47/finish") {
        return Response.json({ text: "Hello there. Goodbye!", segments: [{ text: "private" }] })
      } else if (pathname === "/streams/47/cancel") cancelled++
      else assert.equal(pathname, "/streams/47/heartbeat")
      return new Response(null, { status: 204 })
    },
  })
  const dir = await mkdtemp(join(tmpdir(), "pocket-hex-"))
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const url = `${reservation.url.origin}/api/dictation`
  const port = reservation.port
  await reservation.stop(true)
  const child = Bun.spawn([process.execPath, "src/server.mjs"], {
    cwd: join(import.meta.dir, ".."),
    env: {
      HOST: "127.0.0.1", PORT: String(port), OPENCODE_DISCOVERY: "false", OPENCODE_URL: "",
      XDG_STATE_HOME: dir, HEX_APPLICATION_SUPPORT_DIR: dir,
      HTTP_PROXY: "http://127.0.0.1:1", NO_PROXY: "",
    },
    stdout: "pipe",
  })
  const signal = AbortSignal.timeout(4000)
  const post = (action, key, body) => fetch(`${url}/${action}`, {
    method: "POST", signal, body,
    headers: { "X-Pocket-Dictation": key, "Content-Type": "application/octet-stream" },
  })
  const start = async () => (await (await post("start", "new")).json()).id
  try {
    await child.stdout.getReader().read()
    assert.equal(await start(), null)
    await writeFile(join(dir, "local-api.json"), JSON.stringify({
      token: "secret", pid: process.pid, port: fake.port, apiVersion: "2",
    }), { mode: 0o600 })
    assert.deepEqual(await (await fetch(url, { signal })).json(), { available: true })
    assert.equal((await fetch(`${url}/start`, { method: "POST", signal })).status, 403)
    assert.equal(await start(), null)
    busy = false
    const id = await start()
    assert.match(id, /^[\da-f-]{36}$/)
    assert.equal(await start(), null)
    assert.equal((await post("audio", "other", audio)).status, 409)
    assert.equal((await post("audio", id, audio.slice(1))).status, 400)
    assert.equal((await post("audio", id, new Uint8Array(262146))).status, 413)
    const preview = async (text) => {
      let result
      do {
        result = await (await post("audio", id, audio)).json()
      } while (result.text !== text && !signal.aborted)
      assert.deepEqual(result, { text })
    }
    await preview("Hello ear")
    emit({ type: "segment", segment: 0, text: "Hello there." })
    emit({ type: "partial", segment: 1, stable: "Good", tentative: "bye" })
    await preview("Hello there. Goodbye")
    assert.deepEqual(await (await post("finish", id)).json(), { text: "Hello there. Goodbye!" })
    const next = await start()
    await post("cancel", id)
    assert.equal((await post("heartbeat", next)).status, 200)
    await post("cancel", next)
    assert.equal(cancelled, 1)
    fail = true
    const error = await post("audio", await start(), audio)
    assert.equal(error.status, 409)
    assert.deepEqual(await error.json(), { error: "Dictation interrupted" })
  } finally {
    child.kill()
    await child.exited
    await fake.stop(true)
    await rm(dir, { recursive: true, force: true })
  }
})
