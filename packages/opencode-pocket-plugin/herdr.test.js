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

test("the Spaces mod supplies the matching project's display fields and explicit parent only", async () => {
  const space = { id: "s2", name: "Pocket · main--herdr", folder: "/work/child", tabs: [
    { name: "oc-1", terminals: [{ terminal: "t2" }] },
  ] }
  const execute = async (command, args, options) => {
    if (command === "herdr-app") return { stdout: JSON.stringify({ spaces: [space] }) }
    assert.equal(command, "git")
    assert.equal(options.cwd, space.folder)
    assert.deepEqual(args, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    return { stdout: "/private/project/.bare\n" }
  }
  const shared = {
    "pbogut.projects.spaces": { s1: true, s2: true },
    "pbogut.spaces.rows": [
      { id: "s1", name: "Pocket", branch: "main", icon: { color: "#e3814f" } },
      { id: "s2", name: "Pocket", branch: "2026-10-15-main--herdr", childName: "herdr", depth: 1, worktreeTip: "private" },
    ],
    "pbogut.projects.forks": { fork: { space: "s2", parentSpace: "s1", purpose: "private", branch: "2026-10-15-main--herdr" } },
  }
  const read = async () => JSON.stringify(shared)
  const child = await herdrTerminal("t2", execute, read)
  assert.equal(child.herdr.spaceOrder, 1)
  assert.equal(child.herdr.projectName, "Pocket")
  assert.equal(child.herdr.branch, "2026-10-15-main--herdr")
  assert.equal(child.herdr.childName, "herdr")
  assert.equal(child.herdr.parentSpaceId, "s1")
  assert.ok(child.herdr.projectId)
  assert.equal(JSON.stringify(child).includes("private"), false)
  space.id = "s1"
  space.folder = "/work/main"
  const parent = await herdrTerminal("t2", execute, read)
  assert.equal(parent.herdr.projectId, child.herdr.projectId)
  assert.equal(parent.herdr.color, "#e3814f")
  assert.equal(parent.herdr.parentSpaceId, undefined)
  // A snoozed worktree can be shown at depth zero, and a shell can cd
  // outside its checkout without changing the registered worktree.
  space.id = "s2"
  space.folder = "/work/child"
  const row = shared["pbogut.spaces.rows"][1]
  row.depth = 0
  assert.equal((await herdrTerminal("t2", execute, read)).herdr.parentSpaceId, "s1")
  row.branch = ""
  assert.deepEqual((await herdrTerminal("t2", execute, read)).herdr, child.herdr)
})

test("missing mod state and unrelated rows leave Herdr grouping intact", async () => {
  const execute = async () => ({ stdout: JSON.stringify({ spaces: [
    { id: "s1", name: "Personal", tabs: [{ name: "oc-1", terminals: [{ terminal: "t2" }] }] },
  ] }) })
  for (const read of [
    async () => { throw new Error("not installed") },
    async () => "invalid",
    async () => JSON.stringify({ "pbogut.spaces.rows": [{ id: "s2", name: "private" }] }),
  ]) {
    const result = await herdrTerminal("t2", execute, read)
    assert.deepEqual(result.herdr, { spaceId: "s1", spaceName: "Personal", tabName: "oc-1", spaceOrder: 0, tabOrder: 0 })
  }
})

test("core labels also use the Spaces mod and omit folders, credentials and unlinked parents", async () => {
  const execute = async (command) => {
    if (command === "hc") return { stdout: JSON.stringify({
      address: "t2", cwd: "/private", labels: { where: "chatrix / oc-1", "herdr.space": "s1", token: "private" },
    }) }
    throw new Error("unavailable")
  }
  const read = async () => JSON.stringify({
    "pbogut.projects.spaces": { s1: true },
    "pbogut.spaces.rows": [{ id: "s1", name: "chatrix", branch: "main--chat", childName: "chat", depth: 0 }],
    "pbogut.projects.forks": { fork: { space: "s1", parentSpace: "private", archived: true } },
  })
  assert.deepEqual((await herdrTerminal("t2", execute, read)).herdr, {
    spaceId: "s1", spaceName: "chatrix", tabName: "oc-1", spaceOrder: 0,
    projectName: "chatrix", branch: "main--chat",
  })
})
