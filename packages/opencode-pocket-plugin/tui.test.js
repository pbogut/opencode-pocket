import assert from "node:assert/strict"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "bun:test"
import plugin, { healthOrigin, herdrLabel, resolveOptions, routeState } from "./tui.js"

async function waitFor(predicate, timeout = 1500) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error("Timed out waiting for plugin report")
    await Bun.sleep(10)
  }
}

function context(options) {
  let route = { type: "home" }
  const memory = new Map()
  return {
    options, location: { directory: "/project" },
    storage: { memory(key, { initial }) {
      if (!memory.has(key)) memory.set(key, initial)
      const value = memory.get(key)
      return [value, (mutate) => mutate(value)]
    } },
    client: { server: { info: async () => ({ version: "2.0.29", urls: ["http://127.0.0.1:4321"] }) } },
    data: { listen: () => () => {}, location: { default: () => ({ directory: "/project" }) } },
    ui: { router: { current: () => route, navigate: (next) => { route = next } }, toast: { show() {} } },
  }
}

test("resolves Pocket targets and XDG token paths", () => {
  assert.deepEqual(resolveOptions({}, { XDG_STATE_HOME: "/state" }, "/home/test"), {
    pocketUrl: "http://127.0.0.1:8787", pocketUrls: ["http://127.0.0.1:8787"], tokenFile: "/state/opencode-pocket/plugin-token",
  })
  assert.deepEqual(resolveOptions({ pocketUrls: ["http://localhost:8787", "http://localhost:8787/path", "http://localhost:8788"], tokenFile: "~/token" }, {}, "/home/test"), {
    pocketUrl: "http://localhost:8787", pocketUrls: ["http://localhost:8787", "http://localhost:8788"], tokenFile: "/home/test/token",
  })
})

test("reads the 2.0 router and server info", () => {
  assert.deepEqual(routeState({ type: "session", sessionID: "ses_123" }), { route: "session", sessionId: "ses_123" })
  assert.deepEqual(routeState({ type: "home" }), { route: "home" })
  assert.equal(healthOrigin({ urls: ["http://remote:4000", "http://127.0.0.1:4321"] }), "http://127.0.0.1:4321")
  assert.equal(healthOrigin({ urls: ["http://remote:4000"] }), undefined)
})

test("only the current Herdr terminal's space and tab label are reported", async () => {
  const list = async () => ({ stdout: JSON.stringify({ terminals: [
    { address: "t1", where: "Other / oc-2" },
    { address: "t2", where: " Project / oc-1 ", cwd: "/private" },
  ] }) })
  assert.equal(await herdrLabel("t2", list), "Project / oc-1")
  assert.equal(await herdrLabel("t3", list), "")
  assert.equal(await herdrLabel("t2", async () => { throw new Error("hc unavailable") }), "")
  assert.equal(await herdrLabel("t2", async () => ({ stdout: "invalid" })), "")
  assert.equal(await herdrLabel(undefined, list), "")
})

test("reports independent terminals on one server, preserves identity on reload, and closes relays", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pocket-plugin-"))
  const tokenFile = join(directory, "token")
  await writeFile(tokenFile, "test-token\n")
  const requests = []
  const pocket = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    requests.push({ method: req.method, body: await req.json() })
    return Response.json({ ok: true })
  } })
  const first = context({ pocketUrl: pocket.url.origin, tokenFile })
  const second = context({ pocketUrl: pocket.url.origin, tokenFile })
  let disposeFirst
  let disposeSecond
  try {
    disposeFirst = await plugin.setup(first)
    disposeSecond = await plugin.setup(second)
    await waitFor(() => requests.filter((request) => request.method === "POST").length === 2)
    const [a, b] = requests.map((request) => request.body)
    assert.equal(a.serverUrl, b.serverUrl)
    assert.notEqual(a.instanceNonce, b.instanceNonce)
    assert.notEqual(a.relayUrl, b.relayUrl)
    first.ui.router.navigate({ type: "session", sessionID: "ses_first" })
    await waitFor(() => requests.some((request) => request.body.sessionId === "ses_first"))
    const previous = requests.at(-1).body
    await disposeFirst()
    disposeFirst = null
    assert.equal(requests.at(-1).method, "DELETE")
    disposeFirst = await plugin.setup(first)
    await waitFor(() => requests.at(-1).method === "POST")
    assert.equal(requests.at(-1).body.instanceNonce, previous.instanceNonce)
    assert.ok(requests.at(-1).body.sequence > previous.sequence)
    assert.equal((await fetch(`${b.relayUrl}/api/info`)).status, 401)
  } finally {
    await disposeFirst?.()
    await disposeSecond?.()
    pocket.stop(true)
    await rm(directory, { recursive: true, force: true })
  }
})

test("an unavailable Pocket target does not block other targets or disposal", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pocket-plugin-multi-"))
  const tokenFile = join(directory, "token")
  await writeFile(tokenFile, "token")
  let reports = 0
  const pocket = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { reports++; return Response.json({ ok: true }) } })
  const api = context({ pocketUrls: ["http://127.0.0.1:1", pocket.url.origin], tokenFile })
  const dispose = await plugin.setup(api)
  try {
    await waitFor(() => reports > 0)
    api.ui.router.navigate({ type: "session", sessionID: "ses_new" })
    await waitFor(() => reports > 1)
  } finally {
    await dispose()
    pocket.stop(true)
    await rm(directory, { recursive: true, force: true })
  }
})

test("missing-token recovery continues probing the server after discovery succeeds", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pocket-plugin-recover-"))
  const tokenFile = join(directory, "token")
  const reports = []
  const pocket = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    reports.push(await req.json())
    return Response.json({ ok: true })
  } })
  const api = context({ pocketUrl: pocket.url.origin, tokenFile })
  let serverUrl = "http://127.0.0.1:4321"
  api.client.server.info = async () => ({ version: "2.0.29", urls: [serverUrl] })
  const dispose = await plugin.setup(api)
  try {
    await Bun.sleep(50)
    await writeFile(tokenFile, "token")
    await waitFor(() => reports.some((report) => report.serverUrl === serverUrl))
    serverUrl = "http://127.0.0.1:4322"
    await waitFor(() => reports.some((report) => report.serverUrl === serverUrl), 6500)
    assert.equal(new Set(reports.map((report) => report.instanceNonce)).size, 1)
  } finally {
    await dispose()
    pocket.stop(true)
    await rm(directory, { recursive: true, force: true })
  }
}, 10000)
