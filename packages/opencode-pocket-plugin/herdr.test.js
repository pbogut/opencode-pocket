import assert from "node:assert/strict"
import { test } from "bun:test"
import { herdrTerminal } from "./herdr.js"

test("Herdr reports only the matching pane's space and tab in window order", async () => {
  const spaces = [
    { id: "s1", name: "chatrix / docs", tabs: [{ name: "oc-1", terminals: [{ terminal: "remote/t2" }] }] },
    { id: "s2", name: "chatrix / docs", folder: "/private", tabs: [
      { name: "git", terminals: [{ terminal: "t1", sub_agents: ["t2"] }] },
      { name: "oc-2", terminals: [{ terminal: "t3" }, { terminal: "t2", name: "private" }] },
    ] },
  ]
  const execute = async (command, args) => {
    assert.deepEqual([command, ...args], ["herdr-app", "ls"])
    return { stdout: JSON.stringify({ spaces, recent: ["private"] }) }
  }
  assert.deepEqual(await herdrTerminal("t2", execute), {
    terminalLabel: "chatrix / docs / oc-2",
    herdr: { spaceId: "s2", spaceName: "chatrix / docs", tabName: "oc-2", spaceOrder: 1, tabOrder: 1 },
  })
})

test("a closed Herdr window falls back to the terminal's own core labels", async () => {
  const core = (where, space) => async (command, args) => {
    if (command === "herdr-app") throw new Error("window closed")
    assert.deepEqual([command, ...args], ["hc", "get", "--json", "--", "t2"])
    return { stdout: JSON.stringify({ address: "t2", labels: { where, "herdr.space": space, unrelated: "private" } }) }
  }
  assert.deepEqual(await herdrTerminal("t2", core(" Project / oc-1 ", "s1")), {
    terminalLabel: "Project / oc-1",
    herdr: { spaceId: "s1", spaceName: "Project", tabName: "oc-1" },
  })
  for (const label of ["Custom", "Project / docs / oc-1"]) {
    assert.deepEqual(await herdrTerminal("t2", core(label, "s1")), { terminalLabel: label })
  }
  assert.deepEqual(await herdrTerminal("t2", core("Project / oc-1")), { terminalLabel: "Project / oc-1" })
})

test("absent or invalid Herdr data leaves a regular terminal", async () => {
  let calls = 0
  assert.deepEqual(await herdrTerminal(undefined, async () => { calls++ }), { terminalLabel: "" })
  assert.equal(calls, 0)
  for (const execute of [
    async () => { throw new Error("unavailable") },
    async () => ({ stdout: "invalid" }),
    async () => ({ stdout: JSON.stringify({ spaces: [], address: "other", labels: { where: "Other / oc-1" } }) }),
  ]) {
    assert.deepEqual(await herdrTerminal("t2", execute), { terminalLabel: "" })
  }
})
