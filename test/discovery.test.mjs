import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "bun:test"
import { OpenCodeDiscovery } from "../src/discovery.mjs"

test("discovers the registered 2.0 daemon with private credentials and rejects stale owners", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pocket-discovery-"))
  const file = join(directory, "service.json")
  let pid = 123
  let auth
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    auth = req.headers.get("authorization")
    return Response.json({ version: "2.0.29", pid })
  } })
  const discovery = new OpenCodeDiscovery({ file })
  try {
    await writeFile(file, JSON.stringify({ url: server.url.origin, pid, password: "private" }))
    const up = once(discovery, "up")
    discovery.start()
    assert.equal((await up)[0].url, server.url.origin)
    assert.equal(auth, `Basic ${Buffer.from("opencode:private").toString("base64")}`)
    const down = once(discovery, "down")
    pid++
    await discovery.scan()
    assert.equal((await down)[0].pid, 123)
    await writeFile(file, JSON.stringify({ url: "https://remote.example", pid }))
    await discovery.scan()
    assert.equal(discovery.endpoint, null)
  } finally {
    discovery.stop()
    server.stop(true)
    await rm(directory, { recursive: true, force: true })
  }
})
