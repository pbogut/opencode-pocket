import assert from "node:assert/strict"
import { test } from "bun:test"
import { applyMessagePatch } from "../public/event-stream.js"
import { activitySummary, messageRows, shellInput } from "../public/message-groups.js"
import { conversationMessages } from "../src/opencode-message.mjs"

const assistant = (id, ...parts) => ({ info: { id, role: "assistant" }, parts })
const tool = (tool, status = "completed") => ({ type: "tool", tool, state: { status } })
const text = { type: "text", text: "Progress" }
const thought = { type: "reasoning", time: { end: 10 } }

test("completed activity spans assistant messages and keeps each item's original location", () => {
  const messages = [
    assistant("a", text, tool("shell"), { ...tool("bash"), id: "a:2" }),
    assistant("b", tool("shell"), tool("patch"), tool("read")),
    assistant("c", tool("read"), tool("other"), text),
  ]
  const before = structuredClone(messages)
  const rows = messageRows(messages)
  assert.deepEqual(rows.map(({ info }) => info.id), ["a", "c"])
  const group = rows[0].blocks[1].activity
  assert.deepEqual(activitySummary(group), { completed: "3 commands, 1 edit, 2 reads, 1 tool", active: [] })
  assert.deepEqual(group.map(({ message, index }) => `${message.info.id}:${index}`),
    ["a:1", "a:2", "b:0", "b:1", "b:2", "c:0", "c:1"])
  assert.equal(rows[1].blocks[0].part, text)
  assert.deepEqual(messages, before)
})

test("summaries count completed thoughts, edits and other tools and skip synthetic parts", () => {
  const [row] = messageRows([assistant("a", thought, tool("edit"), tool("write"), tool("apply_patch"),
    { ...text, synthetic: true }, thought, tool("read"), tool("grep"), tool("glob"))])
  assert.equal(activitySummary(row.blocks[0].activity).completed, "3 edits, 2 thoughts, 1 read, 2 tools")
})

test("the first thought or tool starts a group immediately, even when it finishes alone", () => {
  for (const status of ["pending", "streaming", "running", "completed"]) {
    const [row] = messageRows([assistant("a", tool("execute", status))])
    assert.deepEqual(activitySummary(row.blocks[0].activity), status === "completed"
      ? { completed: "1 tool", active: [] } : { completed: "", active: ["execute"] })
  }
  const [row] = messageRows([assistant("a", { type: "reasoning", text: "partial" })])
  assert.deepEqual(activitySummary(row.blocks[0].activity), { completed: "", active: ["Thinking"] })
})

test("running tools share a group with completed actions across assistant messages", () => {
  const rows = messageRows([assistant("a", tool("execute")), assistant("b", tool("execute", "running"))])
  assert.equal(rows.length, 1)
  assert.deepEqual(activitySummary(rows[0].blocks[0].activity), { completed: "1 tool", active: ["execute"] })
})

test("changes stay with surrounding activity and count each changed file once", () => {
  const first = { type: "patch", files: ["a.js", "a.js"] }
  const second = { type: "patch", files: ["a.js", "b.js"] }
  const rows = messageRows([
    assistant("a", tool("shell"), tool("patch"), first),
    assistant("b", thought, second),
    assistant("c", tool("read", "running")),
  ])
  assert.equal(rows.length, 1)
  const [group] = rows[0].blocks
  assert.deepEqual(group.activity.map(({ part }) => part.type), ["tool", "tool", "patch", "reasoning", "patch", "tool"])
  assert.deepEqual(activitySummary(group.activity), {
    completed: "1 command, 1 edit, 1 thought, 2 files changed", active: ["read"],
  })
})

test("a standalone change collapses with its original turn and leaves assistant text visible", () => {
  const rows = messageRows(conversationMessages([
    { type: "user", id: "prompt", text: "Update the layout" },
    { type: "assistant", id: "a", snapshot: { files: ["layout.js"] } },
    { type: "assistant", id: "b", content: [text] },
  ]))
  const group = rows[1].blocks[0].activity
  assert.deepEqual(activitySummary(group), { completed: "1 file changed", active: [] })
  assert.equal(group[0].message.info.parentID, "prompt")
  assert.equal(rows[2].blocks[0].part.text, text.text)
})

test("a change without file names still has a summary", () => {
  const [row] = messageRows([assistant("a", { type: "patch" })])
  assert.deepEqual(activitySummary(row.blocks[0].activity), { completed: "Changes", active: [] })
})

test("failures, text and attachments stay separate and break runs", () => {
  for (const boundary of [tool("shell", "error"), tool("shell", "failed"), text, { type: "file" }]) {
    const [row] = messageRows([assistant("a", tool("read"), boundary, tool("read"), thought)])
    assert.deepEqual(row.blocks.map((block) => block.activity?.length), [1, undefined, 2])
    assert.equal(row.blocks[1].part, boundary)
  }
})

test("a user message separates adjacent assistant actions even when its parts are hidden", () => {
  const rows = messageRows([assistant("a", thought), { info: { role: "user" }, parts: [{ ...text, synthetic: true }] },
    assistant("b", tool("read"))])
  assert.deepEqual(rows.map(({ blocks }) => blocks[0].activity.length), [1, 1])
})

test("user shell commands stay visible between assistant tool calls", () => {
  const command = { type: "tool", name: "bash", state: { status: "completed", input: { command: "pwd" } } }
  const messages = conversationMessages([
    { type: "assistant", id: "a", content: [command, command] },
    { type: "shell", id: "b", command: "git status", time: { completed: 10 } },
    { type: "shell", id: "c", command: "pwd", time: { completed: 11 } },
    { type: "assistant", id: "d", content: [command, command] },
  ])
  const rows = messageRows(messages)
  assert.deepEqual(rows.map(({ blocks }) => blocks[0].activity?.length), [2, undefined, undefined, 2])
  assert.equal(activitySummary(rows[0].blocks[0].activity).completed, "2 commands")
})

test("shell details preserve every option separately from the command", () => {
  const options = { workdir: "/project", timeout: 5000, background: false }
  assert.deepEqual(shellInput("shell", { command: "pwd", ...options }), { command: "pwd", options })
  assert.deepEqual(shellInput("bash", { command: ["git", "status"] }), { command: "git status", options: null })
  assert.equal(shellInput("other", { command: "pwd" }), null)
})

test("parallel results move from active labels to completed counts in the same group", () => {
  const messages = [assistant("a", thought, tool("shell", "running")), assistant("b", tool("read"), tool("read", "running"))]
  const summary = (messages) => activitySummary(messageRows(messages)[0].blocks[0].activity)
  assert.deepEqual(summary(messages), { completed: "1 thought, 1 read", active: ["shell", "read"] })
  const next = applyMessagePatch(messages, { changes: [{ id: "b", parts: [[1, tool("read")]] }] })
  assert.deepEqual(summary(next), { completed: "1 thought, 2 reads", active: ["shell"] })
  const done = applyMessagePatch(next, { changes: [{ id: "a", parts: [[1, tool("shell")]] }] })
  assert.deepEqual(summary(done), { completed: "1 command, 1 thought, 2 reads", active: [] })
})
