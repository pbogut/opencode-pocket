import assert from "node:assert/strict"
import { stat } from "node:fs/promises"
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
  assert.deepEqual(await herdrTerminal("t2", { execute }), {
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
  assert.deepEqual(await herdrTerminal("t2", { execute: core(" Project / oc-1 ", "s1") }), {
    terminalLabel: "Project / oc-1",
    herdr: { spaceId: "s1", spaceName: "Project", tabName: "oc-1" },
  })
  for (const label of ["Custom", "Project / docs / oc-1"]) {
    assert.deepEqual(await herdrTerminal("t2", { execute: core(label, "s1") }), { terminalLabel: label })
  }
  assert.deepEqual(await herdrTerminal("t2", { execute: core("Project / oc-1") }), { terminalLabel: "Project / oc-1" })
})

test("absent or invalid Herdr data leaves a regular terminal", async () => {
  let calls = 0
  assert.deepEqual(await herdrTerminal(undefined, { execute: async () => { calls++ } }), { terminalLabel: "" })
  assert.equal(calls, 0)
  for (const execute of [
    async () => { throw new Error("unavailable") },
    async () => ({ stdout: "invalid" }),
    async () => ({ stdout: JSON.stringify({ spaces: [], address: "other", labels: { where: "Other / oc-1" } }) }),
  ]) {
    assert.deepEqual(await herdrTerminal("t2", { execute }), { terminalLabel: "" })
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
  const child = await herdrTerminal("t2", { execute, read })
  assert.equal(child.herdr.spaceOrder, 1)
  assert.equal(child.herdr.projectName, "Pocket")
  assert.equal(child.herdr.branch, "2026-10-15-main--herdr")
  assert.equal(child.herdr.childName, "herdr")
  assert.equal(child.herdr.parentSpaceId, "s1")
  assert.ok(child.herdr.projectId)
  assert.equal(JSON.stringify(child).includes("private"), false)
  space.id = "s1"
  space.folder = "/work/main"
  const parent = await herdrTerminal("t2", { execute, read })
  assert.equal(parent.herdr.projectId, child.herdr.projectId)
  assert.equal(parent.herdr.color, "#e3814f")
  assert.equal(parent.herdr.parentSpaceId, undefined)
  // A snoozed worktree can be shown at depth zero, and a shell can cd
  // outside its checkout without changing the registered worktree.
  space.id = "s2"
  space.folder = "/work/child"
  const row = shared["pbogut.spaces.rows"][1]
  row.depth = 0
  assert.equal((await herdrTerminal("t2", { execute, read })).herdr.parentSpaceId, "s1")
  row.branch = ""
  assert.deepEqual((await herdrTerminal("t2", { execute, read })).herdr, child.herdr)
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
    const result = await herdrTerminal("t2", { execute, read })
    assert.deepEqual(result.herdr, { spaceId: "s1", spaceName: "Personal", tabName: "oc-1", spaceOrder: 0, tabOrder: 0 })
  }
})

test("a new space can match a registered worktree before the mod publishes its row and space ID", async () => {
  const info = await stat(import.meta.dir, { bigint: true })
  const space = { id: "new", name: "main--review", folder: "/private/review", tabs: [
    { name: "oc-1", terminals: [{ terminal: "t1" }] },
  ] }
  const fork = {
    name: "review", branch: "main--review", folder: space.folder, commonDir: "/private/project/.git",
    parentSpace: "main", purpose: "private", identity: `${info.dev}:${info.ino}:${info.birthtimeNs}`,
  }
  const shared = {
    "pbogut.projects.spaces": { main: true },
    "pbogut.spaces.rows": [{ id: "main", name: "Dotfiles", icon: { color: "#e3814f" } }],
    "pbogut.projects.forks": { fork },
  }
  const spaces = [space]
  const execute = async (command, args, options) => {
    if (command === "herdr-app") return { stdout: JSON.stringify({ spaces }) }
    assert.equal(command, "git")
    assert.equal(options.cwd, space.folder)
    if (!args.includes("--git-dir")) return { stdout: "/private/project/.git\n" }
    return { stdout: `/private/project/.git\n${import.meta.dir}\nmain--review\n` }
  }
  const report = () => herdrTerminal("t1", { execute, read: async () => JSON.stringify(shared) })
  const child = await report()
  assert.equal(child.herdr.spaceId, "new")
  assert.equal(child.herdr.spaceOrder, 0)
  assert.equal(child.herdr.projectName, "Dotfiles")
  assert.equal(child.herdr.color, "#e3814f")
  assert.equal(child.herdr.childName, "review")
  assert.equal(child.herdr.parentSpaceId, "main")
  assert.equal(child.herdr.branch, fork.branch)
  assert.ok(child.herdr.projectId)
  assert.equal(JSON.stringify(child).includes("private"), false)
  assert.equal(JSON.stringify(child).includes(fork.identity), false)
  spaces.push({ ...space, id: "another" })
  assert.equal((await report()).herdr.parentSpaceId, undefined)
  spaces.pop()

  for (const change of [
    { folder: "/private/other" }, { commonDir: "/other/.git" }, { branch: "reused" },
    { identity: "replaced" }, { space: "elsewhere" }, { archived: true }, { parentSpace: "missing" },
  ]) {
    shared["pbogut.projects.forks"] = { fork: { ...fork, ...change } }
    assert.equal((await report()).herdr.parentSpaceId, undefined, JSON.stringify(change))
  }
  shared["pbogut.projects.forks"] = { fork, duplicate: { ...fork } }
  assert.equal((await report()).herdr.parentSpaceId, undefined)

  // The sidebar and project list can refresh before the fork's space ID.
  shared["pbogut.projects.forks"] = { fork }
  shared["pbogut.projects.spaces"].new = true
  shared["pbogut.spaces.rows"].push({ id: "new", name: "Dotfiles", childName: fork.name, branch: fork.branch })
  assert.deepEqual((await report()).herdr, { ...child.herdr, spaceOrder: 1 })
  fork.space = "new"
  assert.equal((await report()).herdr.projectId, child.herdr.projectId)
})

test("pending nested worktrees inherit the published ancestor's label but link to the immediate parent", async () => {
  const space = { id: "leaf", name: "work", folder: "/work/leaf", tabs: [
    { name: "oc-1", terminals: [{ terminal: "t1" }] },
  ] }
  const leaf = {
    name: "leaf", folder: space.folder, branch: "topic", commonDir: "/repo/.git",
    parentSpace: "middle", parentIdentity: "parent-checkout",
  }
  const middle = { parentSpace: "root", identity: leaf.parentIdentity, commonDir: leaf.commonDir }
  const shared = {
    "pbogut.projects.spaces": { root: true },
    "pbogut.spaces.rows": [{ id: "root", name: "Dotfiles" }],
    "pbogut.projects.forks": { leaf, middle },
  }
  const execute = async (command) => ({ stdout: command === "git"
    ? "/repo/.git\n/repo/.git/worktrees/leaf\ntopic\n" : JSON.stringify({ spaces: [space] }) })
  const report = async () => (await herdrTerminal("t1", { execute, read: async () => JSON.stringify(shared) })).herdr
  assert.equal((await report()).projectName, "Dotfiles")
  assert.equal((await report()).parentSpaceId, "middle")
  middle.commonDir = "/other/.git"
  assert.equal((await report()).parentSpaceId, undefined)
  middle.commonDir = leaf.commonDir
  middle.parentSpace = "leaf"
  leaf.space = "leaf"
  assert.equal((await report()).parentSpaceId, undefined)
})

test("an integration terminal left in a former child space reports its OpenCode checkout", async () => {
  const space = { id: "old", name: "Dotfiles · main--old", folder: "/private/removed", tabs: [
    { name: "oc-integrate", terminals: [{ terminal: "t1" }] },
  ] }
  const row = { id: space.id, name: "Dotfiles", branch: "main--old", childName: "old" }
  const shared = { "pbogut.spaces.rows": [row], "pbogut.projects.spaces": { main: true } }
  const read = async () => JSON.stringify(shared)
  let closed = false
  let cwd = "/private/main"
  let resumeDir
  const execute = async (command, args, options) => {
    if (command === "herdr-app") return { stdout: JSON.stringify({ spaces: closed ? [] : [space] }) }
    if (command === "hc") return { stdout: JSON.stringify({
      address: "t1", cwd, labels: {
        where: `${space.name} / oc-integrate`, "herdr.space": space.id, "pbogut.oc.resume-dir": resumeDir,
      },
    }) }
    assert.equal(command, "git")
    assert.equal(options.cwd, "/private/main")
    return { stdout: "/private/main/.git\n" }
  }
  const report = async () => (await herdrTerminal("t1", { directory: "/private/main", execute, read })).herdr
  const orphan = await report()
  assert.equal(orphan.childName, "old")
  assert.equal(orphan.parentSpaceId, undefined)
  assert.ok(orphan.projectId)
  assert.equal(JSON.stringify(orphan).includes("private"), false)
  closed = true
  shared["pbogut.projects.spaces"].old = true
  const core = await report()
  assert.equal(core.projectId, orphan.projectId)
  assert.equal(core.childName, orphan.childName)
  shared["pbogut.projects.forks"] = { parent: { space: "main", folder: "/private/main" } }
  assert.equal((await report()).childName, "old")
  shared["pbogut.projects.forks"].active = { space: "old", parentSpace: "main" }
  const linked = await report()
  assert.equal(linked.projectId, orphan.projectId)
  assert.equal(linked.parentSpaceId, "main")
  closed = false
  delete shared["pbogut.projects.spaces"].old
  assert.equal((await report()).projectId, undefined)
  delete shared["pbogut.projects.forks"]
  delete row.childName
  assert.equal((await report()).projectId, undefined)
  shared["pbogut.spaces.rows"] = []
  space.folder = `${import.meta.dir}/missing-worktree`
  assert.equal((await report()).projectId, orphan.projectId)
  space.folder = import.meta.dir
  assert.equal((await report()).projectId, undefined)
  closed = true
  assert.equal((await report()).projectId, undefined)
  resumeDir = `${import.meta.dir}/missing-worktree`
  assert.equal((await report()).projectId, orphan.projectId)
  cwd = resumeDir
  resumeDir = "/private/main"
  assert.equal((await report()).projectId, orphan.projectId)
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
  assert.deepEqual((await herdrTerminal("t2", { execute, read })).herdr, {
    spaceId: "s1", spaceName: "chatrix", tabName: "oc-1", spaceOrder: 0,
    projectName: "chatrix", branch: "main--chat",
  })
})
