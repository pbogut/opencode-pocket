import { test } from "bun:test"
import assert from "node:assert/strict"
import { connectedTerminal, terminalCards } from "../public/terminal-state.js"

test("following a terminal never falls through to a different terminal after disconnect", () => {
  const instance = { terminals: [
    { instanceNonce: "a", connected: false, sessionId: "ses_a", route: "session" },
    { instanceNonce: "b", connected: true, sessionId: "ses_b", route: "session" },
  ] }
  assert.equal(connectedTerminal(instance, "a"), null)
  assert.equal(connectedTerminal(instance).instanceNonce, "b")
  instance.terminals[0].connected = true
  assert.equal(connectedTerminal(instance), null)
  assert.equal(connectedTerminal(instance, "", "ses_a").instanceNonce, "a")
})

test("shared-server cards represent each terminal without duplicating session identity", () => {
  const instances = [{ id: "shared", terminals: [
    { instanceNonce: "a", connected: true, sessionId: "child", directory: "/a" },
    { instanceNonce: "b", connected: true, sessionId: "root", directory: "/b" },
  ] }, { id: "standalone", terminals: [] }]
  const cards = terminalCards(instances, [{ instanceId: "shared", id: "child", parentID: "root" }, { instanceId: "shared", id: "root" }])
  assert.deepEqual(cards.map((card) => [card.id, card.activeSessionId]), [["shared", "root"], ["shared", "root"], ["standalone", undefined]])
  assert.notEqual(cards[0].terminalId, cards[1].terminalId)
})

test("a terminal on its home screen offers the newest session instead of a sibling's selection", () => {
  const instance = { id: "shared", activeSessionId: "old", terminals: [
    { instanceNonce: "a", connected: true, route: "session", sessionId: "old" },
    { instanceNonce: "b", connected: true, route: "home" },
  ] }
  const cards = terminalCards([instance], [
    { instanceId: "shared", id: "old", time: { updated: 1 } },
    { instanceId: "shared", id: "new", time: { updated: 2 } },
  ])
  assert.deepEqual(cards.map((card) => card.activeSessionId), ["old", "new"])
})
