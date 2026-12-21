import assert from "node:assert/strict"
import { EventEmitter, once } from "node:events"
import { test } from "bun:test"
import { activeSessionId, InstanceManager, instanceIdForUrl } from "../src/instances.mjs"

class FakeBridge extends EventEmitter {
  constructor(config) {
    super()
    this.config = config
    this.connected = true
    this.stopped = false
  }

  async start() {}
  setEndpoint(url, password) { this.config = { ...this.config, openCodeUrl: url, openCodePassword: password } }
  async refresh() {}
  async health() { return { ok: true } }
  async describe() { return { path: { directory: `/work/${this.config.openCodeUrl.at(-1)}` }, project: null } }
  stop() { this.stopped = true }
  snapshot() {
    return {
      connected: this.connected,
      lastError: null,
      lastEventAt: 0,
      sessions: [{ id: "ses_shared", title: this.config.openCodeUrl, directory: "/work" }],
      questions: [{ id: "que_shared", sessionID: "ses_shared" }],
      permissions: [{ id: "per_shared", sessionID: "ses_shared" }],
    }
  }
}

test("active session prefers the TUI route and ignores subagent sessions", () => {
  const sessions = [
    { id: "ses_old", time: { updated: 10 } },
    { id: "ses_child", parentID: "ses_old", time: { updated: 30 } },
    { id: "ses_new", time: { updated: 20 } },
    { id: "ses_archived", time: { updated: 40, archived: 41 } },
  ]

  assert.equal(activeSessionId(sessions, { connected: true, route: "session", sessionId: "ses_old" }), "ses_old")
  assert.equal(activeSessionId(sessions, { connected: true, route: "session", sessionId: "ses_child" }), "ses_old")
  assert.equal(activeSessionId(sessions, { connected: true, route: "home" }), "")
  assert.equal(activeSessionId(sessions, { connected: true, route: "session", sessionId: "missing" }), "")
  assert.equal(activeSessionId(sessions, { connected: false, route: "home" }), "ses_new")
  assert.equal(activeSessionId(sessions, { connected: true, route: "session", sessionId: "ses_archived" }), "ses_archived")
  assert.equal(activeSessionId([{ id: "ses_child", parentId: "ses_parent" }], null), "")
})

test("manager namespaces duplicate OpenCode identities by instance", async () => {
  const manager = new InstanceManager({
    openCodeUrl: "",
    openCodeUsername: "opencode",
    openCodePassword: "",
    openCodeDirectory: "",
  }, { Bridge: FakeBridge })
  const first = await manager.add("http://127.0.0.1:4101")
  const second = await manager.add("http://127.0.0.1:4102")
  const snapshot = manager.snapshot()

  assert.equal(snapshot.instances.length, 2)
  assert.deepEqual(snapshot.instances.map((item) => item.address), ["127.0.0.1:4101", "127.0.0.1:4102"])
  assert.deepEqual(snapshot.instances.map((item) => item.activeSessionId), ["ses_shared", "ses_shared"])
  assert.deepEqual(new Set(snapshot.sessions.map((item) => item.instanceId)), new Set([first.id, second.id]))
  assert.deepEqual(new Set(snapshot.questions.map((item) => item.instanceId)), new Set([first.id, second.id]))
  assert.deepEqual(new Set(snapshot.permissions.map((item) => item.instanceId)), new Set([first.id, second.id]))
  assert.notEqual(first.id, second.id)
  assert.equal(first.id, instanceIdForUrl("http://127.0.0.1:4101"))

  const event = once(manager, "event")
  second.bridge.emit("event", { type: "session.status", sessionId: "ses_shared" })
  assert.equal((await event)[0].instanceId, second.id)

  assert.equal(manager.remove(first.id), true)
  assert.equal(first.bridge.stopped, true)
  assert.equal(manager.snapshot().instances.length, 1)
  manager.stop()
})

test("manager tracks current TUI routes and rejects stale reports", async () => {
  const manager = new InstanceManager({
    openCodeUrl: "",
    openCodeUsername: "opencode",
    openCodePassword: "",
    openCodeDirectory: "",
  }, { Bridge: FakeBridge })
  const instance = await manager.add("http://127.0.0.1:4201")
  await manager.updateTuiState({
    serverUrl: "http://localhost:4201",
    route: "session",
    sessionId: "ses_new",
    instanceNonce: "nonce-1",
    sequence: 2,
    pluginVersion: "test",
  })
  assert.equal(instance.tui.sessionId, "ses_new")
  assert.equal(instance.tui.connected, true)

  await manager.updateTuiState({
    serverUrl: "http://127.0.0.1:4201",
    route: "home",
    instanceNonce: "nonce-1",
    sequence: 1,
  })
  assert.equal(instance.tui.sessionId, "ses_new")

  const renamed = once(manager, "state")
  await manager.updateTuiState({
    serverUrl: instance.url, route: "session", sessionId: "ses_new", instanceNonce: "nonce-1",
    sequence: 3, terminalLabel: "Project / oc-1",
  })
  assert.equal((await renamed)[0].instances[0].terminals[0].terminalLabel, "Project / oc-1")
  assert.equal(instance.tui.routeSequence, 2)

  manager.expireTuiStates(instance.tui.lastSeenAt + 12_001)
  assert.equal(instance.tui.connected, false)
  manager.stop()
})

test("Herdr changes update the sidebar without changing routes or publishing private fields", async () => {
  const manager = new InstanceManager({}, { Bridge: FakeBridge })
  const report = {
    serverUrl: "http://127.0.0.1:4202", instanceNonce: "tui", route: "session", sessionId: "ses_shared",
    terminalLabel: "chatrix / oc-1", relayUrl: "http://127.0.0.1:4203",
  }
  const space = { spaceId: "a", spaceName: "chatrix", tabName: "oc-1", spaceOrder: 1, tabOrder: 0 }
  try {
    const instance = await manager.updateTuiState({ ...report, sequence: 1 })
    const updates = []
    manager.on("state", (state) => updates.push(state.instances[0].terminals[0]))
    await manager.updateTuiState({ ...report, sequence: 2, herdr: { ...space, labels: { secret: true } } })
    assert.deepEqual(updates[0].herdr, space)
    assert.equal(JSON.stringify(manager.snapshot()).includes("secret"), false)
    await manager.updateTuiState({ ...report, sequence: 3, herdr: { ...space } })
    assert.equal(updates.length, 1)
    await manager.updateTuiState({ ...report, sequence: 4, herdr: { ...space, tabOrder: 2 } })
    await manager.updateTuiState({ ...report, sequence: 5, herdr: { ...space, spaceId: "b", tabOrder: -1 } })
    assert.equal(updates[1].herdr.tabOrder, 2)
    assert.equal(updates[2].herdr.spaceId, "b")
    assert.equal(updates[2].herdr.tabOrder, undefined)
    await manager.updateTuiState({ ...report, sequence: 6, herdr: { ...space, spaceId: {} } })
    assert.equal(updates[3].herdr, undefined)
    assert.equal(instance.tui.routeSequence, 1)
  } finally { manager.stop() }
})

test("the browser receives only validated Herdr project and branch fields", async () => {
  const manager = new InstanceManager({}, { Bridge: FakeBridge })
  const report = { serverUrl: "http://127.0.0.1:4205", instanceNonce: "tui", route: "home" }
  const labels = { spaceId: "a", spaceName: "chatrix", tabName: "oc-1" }
  const project = {
    projectId: "a".repeat(64), projectName: "chatrix", color: "#e3814f", branch: "2026-10-15-chat--fix",
    parentSpaceId: "p", childName: "fix",
  }
  try {
    await manager.updateTuiState({ ...report, sequence: 1, herdr: {
      ...labels, ...project, folder: "/private", worktreeTip: "private",
    } })
    assert.deepEqual(manager.snapshot().instances[0].tui.herdr, { ...labels, ...project })
    const updated = once(manager, "state")
    await manager.updateTuiState({ ...report, sequence: 2, herdr: {
      ...labels, projectName: [], branch: "b".repeat(300), childName: "", parentSpaceId: null,
      projectId: "/private/.git", color: "#ffffff; background:url(untrusted)",
    } })
    assert.deepEqual((await updated)[0].instances[0].tui.herdr, labels)
  } finally { manager.stop() }
})

test("core labels retain window order only for matching spaces and tabs", async () => {
  const manager = new InstanceManager({}, { Bridge: FakeBridge })
  const report = { serverUrl: "http://127.0.0.1:4203", instanceNonce: "tui", route: "home" }
  const labels = { spaceId: "a", spaceName: "chatrix", tabName: "oc-10" }
  const ordered = { ...labels, spaceOrder: 1, tabOrder: 0 }
  try {
    const current = () => manager.snapshot().instances[0].tui.herdr
    await manager.updateTuiState({ ...report, sequence: 1, herdr: ordered })
    await manager.updateTuiState({ ...report, sequence: 2, herdr: labels })
    assert.deepEqual(current(), ordered)
    await manager.updateTuiState({ ...report, sequence: 3, herdr: { ...labels, tabName: "another" } })
    assert.equal(current().tabOrder, undefined)
    assert.equal(current().spaceOrder, 1)
    await manager.updateTuiState({ ...report, sequence: 4, herdr: { ...labels, spaceId: "b" } })
    assert.equal(current().spaceOrder, undefined)
  } finally { manager.stop() }
})

test("the newest space position survives cached heartbeats and a closed window across servers", async () => {
  const manager = new InstanceManager({}, { Bridge: FakeBridge })
  const report = (port, sequence, spaceOrder) => manager.updateTuiState({
    serverUrl: `http://127.0.0.1:${port}`, route: "home", instanceNonce: `tui-${port}`, sequence,
    herdr: { spaceId: "z", spaceName: "Z", tabName: `oc-${port}`, spaceOrder },
  })
  try {
    await report(4201, 1, 2)
    await report(4202, 1, 2)
    await report(4202, 2, 0)
    await report(4201, 2, 2) // cached before the move
    await report(4201, 3)
    await report(4202, 3)
    assert.deepEqual(manager.snapshot().instances.map((i) => i.terminals[0].herdr.spaceOrder), [0, 0])
    await report(4201, 4, 0)
    await manager.add("http://127.0.0.1:4201", { source: "service" })
    manager.removeTuiState({ serverUrl: "http://127.0.0.1:4201", instanceNonce: "tui-4201" })
    await report(4202, 4, 1)
    await report(4201, 5)
    assert.deepEqual(manager.snapshot().instances.map((i) => i.terminals[0].herdr.spaceOrder), [1, 1])
  } finally { manager.stop() }
})

test("plugin reports discover loopback instances and own their lifecycle", async () => {
  const manager = new InstanceManager({
    openCodeUrl: "",
    openCodeUsername: "opencode",
    openCodePassword: "",
    openCodeDirectory: "",
  }, { Bridge: FakeBridge })
  const instance = await manager.updateTuiState({
    serverUrl: "http://127.0.0.1:4301",
    route: "home",
    instanceNonce: "nonce-plugin",
    sequence: 1,
  })

  assert.equal(instance.source, "plugin")
  assert.equal(manager.snapshot().instances.length, 1)
  assert.equal(manager.removeTuiState({ serverUrl: "http://localhost:4301", instanceNonce: "nonce-plugin" }), true)
  assert.equal(instance.bridge.stopped, true)
  assert.equal(manager.snapshot().instances.length, 0)

  const expired = await manager.updateTuiState({
    serverUrl: "http://127.0.0.1:4302",
    route: "home",
    instanceNonce: "nonce-expired",
    sequence: 1,
  })
  manager.expireTuiStates(expired.tui.lastSeenAt + 12_001)
  assert.equal(expired.bridge.stopped, true)
  assert.equal(manager.snapshot().instances.length, 0)

  await assert.rejects(manager.updateTuiState({
    serverUrl: "http://192.168.1.10:4303",
    route: "home",
    instanceNonce: "nonce-remote",
    sequence: 1,
  }), (error) => {
    assert.equal(error.message, "Invalid plugin state report: serverUrl")
    assert.equal(error.statusCode, 400)
    return true
  })
  assert.equal(manager.snapshot().instances.length, 0)
  manager.stop()
})

test("plugin disconnect keeps instances discovered from another source", async () => {
  const manager = new InstanceManager({
    openCodeUrl: "",
    openCodeUsername: "opencode",
    openCodePassword: "",
    openCodeDirectory: "",
  }, { Bridge: FakeBridge })
  const instance = await manager.add("http://127.0.0.1:4401", { source: "service" })
  const reported = await manager.updateTuiState({
    serverUrl: "http://localhost:4401",
    route: "home",
    instanceNonce: "nonce-shared",
    sequence: 1,
  })

  assert.equal(reported, instance)
  manager.removeTuiState({ serverUrl: "http://localhost:4401", instanceNonce: "nonce-shared" })
  assert.equal(manager.snapshot().instances.length, 1)
  assert.equal(instance.source, "service")
  assert.equal(instance.tui.connected, false)
  manager.stop()
})

test("manager removes stale service instances after an offline grace period", async () => {
  const manager = new InstanceManager({
    openCodeUrl: "",
    openCodeUsername: "opencode",
    openCodePassword: "",
    openCodeDirectory: "",
  }, { Bridge: FakeBridge })
  const stale = await manager.add("http://127.0.0.1:4501", { source: "service" })
  stale.bridge.connected = false

  manager.expireOfflineSources(1_000)
  manager.expireOfflineSources(31_000)
  assert.equal(manager.snapshot().instances.length, 1)

  manager.expireOfflineSources(31_001)
  assert.equal(stale.bridge.stopped, true)
  assert.equal(manager.snapshot().instances.length, 0)
  manager.stop()
})

test("manager resets service expiry after reconnect and preserves configured instances", async () => {
  const manager = new InstanceManager({
    openCodeUrl: "",
    openCodeUsername: "opencode",
    openCodePassword: "",
    openCodeDirectory: "",
  }, { Bridge: FakeBridge })
  const recovered = await manager.add("http://127.0.0.1:4601", { source: "service" })
  recovered.bridge.connected = false
  manager.expireOfflineSources(1_000)
  recovered.bridge.connected = true
  manager.expireOfflineSources(20_000)
  recovered.bridge.connected = false
  manager.expireOfflineSources(25_000)
  manager.expireOfflineSources(50_001)
  assert.equal(manager.snapshot().instances.length, 1)

  const configured = await manager.add("http://127.0.0.1:4602", { source: "configured" })
  configured.bridge.connected = false
  manager.expireOfflineSources(60_000)
  manager.expireOfflineSources(100_001)
  assert.equal(recovered.bridge.stopped, true)
  assert.equal(manager.snapshot().instances.length, 1)
  assert.equal(manager.get(configured.id), configured)
  manager.stop()
})

test("the browser address excludes credentials, path, query and fragment", async () => {
  const manager = new InstanceManager({}, { Bridge: FakeBridge })
  await manager.add("https://user:secret@example.com:8443/path?key=value#fragment", { source: "configured" })
  const [server] = manager.snapshot().instances
  assert.equal(server.address, "example.com:8443")
  assert.equal(server.url, undefined)
  manager.stop()
})

test("shared and standalone terminals keep independent routes and share one bridge per server", async () => {
  const selected = []
  const relays = ["first", "second", "standalone"].map((name) => Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      selected.push({ name, authorization: req.headers.get("authorization"), body: await req.json() })
      return Response.json({ ok: true })
    },
  }))
  const manager = new InstanceManager({ pluginToken: "private-token" }, { Bridge: FakeBridge })
  try {
    const first = await manager.updateTuiState({ serverUrl: "http://127.0.0.1:4701", relayUrl: relays[0].url.origin, instanceNonce: "first", sequence: 1, route: "session", sessionId: "ses_first" })
    const second = await manager.updateTuiState({ serverUrl: "http://127.0.0.1:4701", relayUrl: relays[1].url.origin, instanceNonce: "second", sequence: 1, route: "session", sessionId: "ses_second", directory: "/work" })
    const standalone = await manager.updateTuiState({ serverUrl: "http://127.0.0.1:4702", relayUrl: relays[2].url.origin, instanceNonce: "standalone", sequence: 1, route: "home", directory: "/work" })
    assert.equal(first, second)
    assert.notEqual(first, standalone)
    assert.equal(manager.snapshot().instances.length, 2)
    assert.equal(manager.snapshot().sessions.length, 2)
    assert.equal(manager.snapshot().instances[0].terminals.length, 2)
    assert.deepEqual(manager.snapshot().instances.map((item) => item.address), ["127.0.0.1:4701", "127.0.0.1:4702"])
    assert.equal(JSON.stringify(manager.snapshot()).includes("relayUrl"), false)
    assert.equal(JSON.stringify(manager.snapshot()).includes("private-token"), false)
    await assert.rejects(manager.selectSession(standalone.id, "ses_shared", "standalone"), { statusCode: 409 })
    await assert.rejects(manager.selectSession(first.id, "missing", "second"), { statusCode: 409 })
    await manager.selectSession(first.id, "ses_shared", "second")
    assert.equal(selected[0].name, "second")
    assert.deepEqual(selected[0].body, { sessionId: "ses_shared" })
    assert.equal(selected[0].authorization, `Basic ${Buffer.from("opencode:private-token").toString("base64")}`)
    await assert.rejects(manager.selectSession(first.id, "ses_shared"), { statusCode: 400 })
    assert.equal(selected.length, 1)
    manager.removeTuiState({ serverUrl: first.url, instanceNonce: "first", sequence: 2 })
    assert.equal(first.bridge.stopped, false)
    assert.equal(first.bridge.config.openCodeUrl, relays[1].url.origin)
    assert.equal(first.terminals.get("second").sessionId, "ses_second")
    await assert.rejects(manager.selectSession(first.id, "ses_shared"), { statusCode: 400 })
    assert.equal(selected.length, 1)
    first.bridge.createSession = async (directory) => ({ id: "ses_shared", directory })
    assert.equal((await manager.createSession(first.id, "", "second")).directory, "/work")
    assert.equal(selected.length, 2)
    assert.equal((await manager.createSession(first.id, "/other")).directory, "/other")
    assert.equal(selected.length, 2)
    manager.removeTuiState({ serverUrl: first.url, instanceNonce: "second", sequence: 2 })
    assert.equal(first.bridge.stopped, true)
    assert.equal(standalone.bridge.stopped, false)
  } finally {
    manager.stop()
    for (const relay of relays) relay.stop(true)
  }
})

test("a stale picker cannot create or select sessions outside the terminal directory", async () => {
  const manager = new InstanceManager({}, { Bridge: FakeBridge })
  try {
    const instance = await manager.updateTuiState({
      serverUrl: "http://127.0.0.1:4703", relayUrl: "http://127.0.0.1:4704", instanceNonce: "a",
      sequence: 1, route: "session", sessionId: "ses_other", directory: "/other",
    })
    await assert.rejects(manager.selectSession(instance.id, "ses_shared", "a"), { statusCode: 409 })
    await assert.rejects(manager.createSession(instance.id, "/work", "a"), { statusCode: 409 })
  } finally { manager.stop() }
})

test("closing the last terminal restores direct access to the discovered daemon", async () => {
  const manager = new InstanceManager({ pluginToken: "relay-token" }, { Bridge: FakeBridge })
  try {
    const instance = await manager.add("http://127.0.0.1:4801", { source: "service", password: "daemon-password" })
    await manager.updateTuiState({ serverUrl: instance.url, relayUrl: "http://127.0.0.1:4802", instanceNonce: "terminal", sequence: 1, route: "home" })
    assert.equal(instance.bridge.config.openCodeUrl, "http://127.0.0.1:4802")
    manager.removeTuiState({ serverUrl: instance.url, instanceNonce: "terminal", sequence: 2 })
    assert.equal(instance.bridge.stopped, false)
    assert.equal(instance.bridge.config.openCodeUrl, instance.url)
    assert.equal(instance.bridge.config.openCodePassword, "daemon-password")
  } finally { manager.stop() }
})

test("a terminal moving to a restarted daemon retires its old connection and rejects delayed reports", async () => {
  const manager = new InstanceManager({}, { Bridge: FakeBridge })
  try {
    const report = { serverUrl: "http://127.0.0.1:4901", instanceNonce: "moving", sequence: 1, route: "home" }
    const old = await manager.updateTuiState(report)
    const current = await manager.updateTuiState({ ...report, serverUrl: "http://127.0.0.1:4902", sequence: 2 })
    assert.equal(old.bridge.stopped, true)
    assert.equal(manager.snapshot().instances.length, 1)
    await manager.updateTuiState(report)
    assert.equal(manager.snapshot().instances.length, 1)
    assert.equal(manager.snapshot().instances[0].id, current.id)
  } finally { manager.stop() }
})
