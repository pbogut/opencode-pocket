import { test } from "bun:test"
import assert from "node:assert/strict"
import { connectedTerminal, newSessionDirectories, recentRootSessions, routeTerminal, selectionPending, serverSessionPage, terminalCards, terminalSpaces } from "../public/terminal-state.js"
import { indexSessions } from "../public/event-stream.js"

test("pending selection yields to an acknowledgement or a superseding terminal route, including a return to the original session", () => {
  const pending = { sessionId: "b", routeSequence: 4 }
  const terminal = { route: "session", connected: true, sessionId: "a", sequence: 10, routeSequence: 4 }
  assert.equal(selectionPending(terminal, pending), true)
  assert.equal(selectionPending({ ...terminal, sessionId: "b", routeSequence: 11 }, pending), false)
  assert.equal(selectionPending({ ...terminal, route: "home", routeSequence: 12 }, pending), false)
  assert.equal(selectionPending({ ...terminal, sessionId: "c", routeSequence: 12 }, pending), false)
  assert.equal(selectionPending({ ...terminal, routeSequence: 12 }, pending), false)
})

test("following a terminal never falls through to a different terminal after disconnect", () => {
  const instance = { terminals: [
    { instanceNonce: "a", connected: false, sessionId: "ses_a", route: "session" },
    { instanceNonce: "b", connected: true, sessionId: "ses_b", route: "session" },
  ] }
  assert.equal(connectedTerminal(instance, "a"), null)
  assert.equal(connectedTerminal(instance).instanceNonce, "b")
  assert.equal(connectedTerminal(instance, "", "ses_a"), null)
  instance.terminals[0].connected = true
  assert.equal(connectedTerminal(instance), null)
  assert.equal(connectedTerminal(instance, "", "ses_a").instanceNonce, "a")
})

test("shared-server cards represent each terminal without duplicating session identity", () => {
  const instances = [{ id: "shared", terminals: [
    { instanceNonce: "a", connected: true, route: "session", sessionId: "child", directory: "/a", terminalLabel: "Project / oc-1" },
    { instanceNonce: "b", connected: true, route: "session", sessionId: "root", directory: "/b" },
  ] }, { id: "standalone", terminals: [] }]
  const cards = terminalCards(instances, [{ instanceId: "shared", id: "child", parentID: "root" }, { instanceId: "shared", id: "root" }])
  const index = indexSessions([{ instanceId: "other", id: "child" }, { instanceId: "shared", id: "child", parentID: "root" }, { instanceId: "shared", id: "root" }])
  assert.deepEqual(terminalCards(instances, index), cards)
  assert.deepEqual(cards.map((card) => [card.id, card.activeSessionId]), [["shared", "root"], ["shared", "root"], ["standalone", undefined]])
  assert.notEqual(cards[0].terminalId, cards[1].terminalId)
  assert.deepEqual(cards.slice(0, 2).map((card) => card.terminalLabel), ["Project / oc-1", "Terminal 2"])
})

test("Herdr spaces group by ID across servers and preserve distinct terminals in window order", () => {
  const terminal = (id, herdr) => ({ connected: true, instanceNonce: id, route: "session", sessionId: "same", herdr })
  const space = { spaceId: "a", spaceName: "chatrix", spaceOrder: 3, tabName: "oc-1", tabOrder: 4 }
  const cards = terminalCards([
    { id: "shared", terminals: [
      terminal("outside"), terminal("first", space),
      terminal("elsewhere", { ...space, spaceId: "b", spaceOrder: 0 }),
      { ...terminal("closed", space), connected: false },
    ] },
    { id: "standalone", terminals: [terminal("second", { ...space, tabName: "oc-2", tabOrder: 0 })] },
  ], [{ instanceId: "shared", id: "same" }, { instanceId: "standalone", id: "same" }])
  const groups = terminalSpaces(cards)
  assert.deepEqual(groups.map((group) => group.name), ["chatrix", "chatrix", "Other terminals"])
  assert.notEqual(groups[0].key, groups[1].key)
  assert.deepEqual(groups.map((group) => group.terminals.map((card) => card.terminalId)), [
    ["elsewhere"], ["second", "first"], ["outside"],
  ])
  assert.deepEqual(groups[1].terminals.map((card) => card.id), ["standalone", "shared"])
})

test("Herdr core labels use natural tab order and a rename keeps the space key", () => {
  const cards = ["oc-10", "oc-2", "oc-1"].map((tabName) => ({
    tui: { herdr: { spaceId: "s1", spaceName: "chatrix", tabName } },
  }))
  const [before] = terminalSpaces(cards)
  assert.deepEqual(before.terminals.map((card) => card.tui.herdr.tabName), ["oc-1", "oc-2", "oc-10"])
  for (const card of cards) card.tui.herdr.spaceName = "chat"
  const [after] = terminalSpaces(cards)
  assert.equal(after.key, before.key)
  assert.equal(after.name, "chat")
})

test("a space uses the window position reported by any of its terminals", () => {
  const card = (spaceId, spaceOrder) => ({ tui: { herdr: { spaceId, spaceOrder, spaceName: spaceId, tabName: "oc" } } })
  assert.deepEqual(terminalSpaces([card("Z"), card("A", 1), card("Z", 0)]).map((g) => g.name), ["Z", "A"])
})

test("a root URL can only infer a terminal when its entire session family matches one terminal", () => {
  const child = { connected: true, instanceNonce: "a", route: "session", sessionId: "child" }
  const root = { connected: true, instanceNonce: "b", route: "session", sessionId: "root" }
  const instance = { id: "shared", terminals: [child] }
  const sessions = [{ instanceId: "shared", id: "child", parentID: "root" }, { instanceId: "shared", id: "root" }]
  assert.equal(connectedTerminal(instance, "", "root", sessions), child)
  instance.terminals.push(root)
  assert.equal(connectedTerminal(instance, "", "root", sessions), null)
  assert.equal(connectedTerminal(instance, "a", "root", sessions), child)
  child.connected = false
  assert.equal(connectedTerminal(instance, "a", "root", sessions), null)
})

test("choosing Sessions keeps the same conversation independent even with one matching terminal", () => {
  const terminal = { instanceNonce: "t", connected: true, route: "session", sessionId: "chat" }
  const instance = { id: "shared", terminals: [terminal] }
  const independent = { instanceId: "shared", terminalId: "" }
  assert.equal(routeTerminal(instance, null, "chat"), terminal)
  assert.equal(routeTerminal(instance, independent, "chat"), null)
  assert.equal(routeTerminal(instance, { ...independent, terminalId: "t" }, "chat"), terminal)
  assert.equal(routeTerminal(instance, { instanceId: "other", terminalId: "t" }, "chat"), null)
  terminal.sessionId = "coding"
  assert.equal(routeTerminal(instance, independent, "coding"), null)
})

test("home and unresolved routes never borrow another session on the server", () => {
  const instance = { id: "shared", activeSessionId: "old", terminals: [
    { instanceNonce: "a", connected: true, route: "session", sessionId: "old" },
    { instanceNonce: "b", connected: true, route: "home", directory: "/other" },
    { instanceNonce: "c", connected: true, route: "session", sessionId: "orphan" },
    { instanceNonce: "d", connected: true, route: "session", sessionId: "cycle" },
  ] }
  const cards = terminalCards([instance], [
    { instanceId: "shared", id: "old", time: { updated: 1 } },
    { instanceId: "shared", id: "new", directory: "/new", time: { updated: 2 } },
    { instanceId: "shared", id: "orphan", parentId: "missing" },
    { instanceId: "other", id: "missing" },
    { instanceId: "shared", id: "cycle", parentID: "cycle" },
  ])
  assert.deepEqual(cards.map((card) => card.activeSessionId), ["old", "", "", ""])
})

test("the session drawer filters by instance and exact terminal directory before taking ten roots", () => {
  const root = { instanceId: "shared", directory: "/work", id: "root", time: { updated: 1 } }
  const sessions = [
    ...Array.from({ length: 11 }, (_, i) => ({ ...root, id: `other-${i}`, directory: "/work/sub", time: { updated: i + 3 } })),
    { ...root, instanceId: "other" }, { ...root, id: "child", parentId: "root" },
    root, { ...root, id: "new", time: { created: 2 } },
  ]
  assert.deepEqual(recentRootSessions(sessions, "shared", "/work").map((s) => s.id), ["new", "root"])
  assert.deepEqual(recentRootSessions(sessions, "shared", ""), [])
  assert.equal(recentRootSessions(sessions, "shared").length, 10)
})

test("archived roots stay out of the default session list, counts, search and recent directories", () => {
  const archived = { instanceId: "one", id: "same", directory: "/old", time: { archived: 12, updated: 11 } }
  const visible = { instanceId: "one", id: "visible", directory: "/work", time: { updated: 1 } }
  const sessions = [archived, visible, { ...archived, instanceId: "two", time: { created: 1 } }]
  assert.deepEqual(serverSessionPage(sessions, "one", "", { limit: 1 }), { expanded: true, count: 1, sessions: [visible] })
  assert.equal(serverSessionPage(sessions, "one", "/old").count, 0)
  assert.equal(serverSessionPage(sessions, "two", "/old").count, 1)
  assert.deepEqual(recentRootSessions(sessions, "one"), [visible])
  assert.deepEqual(recentRootSessions(sessions, "one", "/old"), [])
  assert.deepEqual(newSessionDirectories({ id: "one" }, sessions, archived), { directory: "", choices: ["/work"] })
})

test("the archive searches only archived roots on each server and shows the most recently archived first", () => {
  const first = { instanceId: "one", id: "first", title: "Recipes", directory: "/old", time: { archived: 10, updated: 9 } }
  const last = { ...first, id: "last", title: "Travel", time: { archived: 20, updated: 2 } }
  const sessions = [
    first, last, { ...last, instanceId: "two" }, { ...last, id: "visible", time: { updated: 30 } },
    { ...last, id: "child", parentID: "last" }, { ...last, id: "child2", parentId: "last" },
  ]
  const page = (query, options) => serverSessionPage(sessions, "one", query, { archived: true, savedExpanded: false, ...options })
  assert.deepEqual(page("", { limit: 1 }), { expanded: true, count: 2, sessions: [last] })
  assert.deepEqual(page("/OLD").sessions, [last, first])
  assert.deepEqual(page("recipes", { limit: 1 }).sessions, [first])
  assert.deepEqual(page("", { searchExpanded: false }), { expanded: false, count: 2, sessions: [] })
  assert.equal(page("missing").count, 0)
})

test("the Sessions tab searches the whole server before limiting recent results", () => {
  const chat = { instanceId: "shared", directory: "/Personal", id: "same", title: "General chat", time: { created: 1 } }
  const sessions = [
    chat, { ...chat, instanceId: "other" }, { ...chat, id: "child", parentID: "same" },
    ...Array.from({ length: 11 }, (_, i) => ({ instanceId: "shared", id: String(i), time: { updated: i + 2 } })),
  ]
  const page = serverSessionPage(sessions, "shared", "")
  assert.equal(page.sessions.length, 10)
  assert.equal(page.count, 12)
  assert.equal(page.sessions[0].id, "10")
  assert.equal(serverSessionPage(sessions, "shared", "", { limit: 35 }).sessions.at(-1), chat)
  assert.deepEqual(serverSessionPage(sessions, "shared", " CHAT "), { expanded: true, count: 1, sessions: [chat] })
  assert.deepEqual(serverSessionPage(sessions, "shared", "/personal").sessions, [chat])
  assert.deepEqual(serverSessionPage(sessions, "shared", "unknown").sessions, [])
})

test("server sections default to open only for a single server and honor saved choices", () => {
  const root = { instanceId: "coding", id: "same" }
  const sessions = [root, { ...root, instanceId: "chat" }, { ...root, id: "child", parentId: "same" }]
  const page = (serverCount, savedExpanded) => serverSessionPage(sessions, "coding", "", { serverCount, savedExpanded })
  assert.deepEqual(page(1), { expanded: true, count: 1, sessions: [root] })
  assert.deepEqual(page(2), { expanded: false, count: 1, sessions: [] })
  assert.deepEqual(page(2, true), page(1))
  assert.deepEqual(page(1, false), page(2))
})

test("search reveals matches in collapsed sections without changing the saved layout", () => {
  const chat = { instanceId: "chat", id: "one", title: "Recipes" }
  const sessions = [chat, { ...chat, id: "two", title: "Travel" }]
  const options = { savedExpanded: false }
  const page = (query) => serverSessionPage(sessions, "chat", query, options)
  assert.deepEqual(page("recipes"), { expanded: true, count: 1, sessions: [chat] })
  options.searchExpanded = false
  assert.deepEqual(page("recipes"), { expanded: false, count: 1, sessions: [] })
  options.searchExpanded = true
  assert.deepEqual(page("  "), { expanded: false, count: 2, sessions: [] })
})

test("new sessions suggest distinct recent directories on the selected server only", () => {
  const server = { id: "coding", path: { directory: "/home" } }
  const current = { instanceId: "coding", id: "same", directory: "/code" }
  const other = { ...current, instanceId: "chat", directory: "/other" }
  const sessions = [
    current, other, { ...current, id: "duplicate" },
    { ...current, id: "child", parentId: "same", directory: "/child" },
    { ...current, id: "latest", directory: "/code/new", time: { updated: 10 } },
  ]
  assert.deepEqual(newSessionDirectories(server, sessions, current, "/chosen"), {
    directory: "/chosen", choices: ["/code/new", "/code", "/home"],
  })
  assert.equal(newSessionDirectories(server, sessions, current).directory, "/code")
  assert.equal(newSessionDirectories(server, sessions, other).directory, "/home")
  assert.deepEqual(newSessionDirectories({ id: "empty" }, sessions, current), { directory: "", choices: [] })
})
