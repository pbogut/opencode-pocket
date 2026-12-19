import assert from "node:assert/strict"
import { test } from "bun:test"
import { MessageStream, readWindow, withLiveParts } from "../src/message-stream.mjs"

test("transcript reads use a short overlapping tail and recover on a gap", async () => {
  const rows = Array.from({ length: 150 }, (_, id) => ({ id: String(id) }))
  const limits = []
  let end = 120
  const bridge = { readTranscript(sid, limit) { limits.push(limit); return rows.slice(0, end).slice(-limit) } }
  const initial = await readWindow(bridge, "s")
  end += 1
  rows[119] = { id: "119", status: "done" }
  const updated = await readWindow(bridge, "s", initial)
  assert.deepEqual(updated, rows.slice(1, end))
  rows[80] = { id: "80", status: "done" }
  assert.deepEqual(await readWindow(bridge, "s", updated, new Set(["80"])), rows.slice(1, end))
  end = 150
  assert.deepEqual(await readWindow(bridge, "s", updated), rows.slice(-120))
  assert.deepEqual(limits, [120, 6, 6, 120, 6, 120])
})

test("live parts preserve earlier tools and leave the delivered baseline intact", () => {
  const tool = { type: "tool" }
  const base = [{ info: { id: "a" }, parts: [tool, { type: "text", text: "hi" }] }]
  const live = new Map([[1, { id: "a", ordinal: 1, type: "text", text: "hi there" }]])
  const next = withLiveParts(base, live, "s")
  assert.equal(base[0].parts[1].text, "hi")
  assert.equal(next[0].parts[0], tool)
  assert.equal(next[0].parts[1].text, "hi there")
})

test("joining mid-step keeps the transcript prefix when a delta arrives before the first read", async () => {
  for (const [text, deltas, expected] of [
    ["old", [" suffix"], "old suffix"],
    ["old suffix", [" suffix"], "old suffix"],
    ["old a", ["a", "b"], "old ab"],
    ["old aa", ["a", "a", "a", "b"], "old aaab"],
    ["old aba", ["abab", "c"], "old ababc"],
  ]) {
    const stream = new MessageStream({ readTranscript: () => [
      { type: "assistant", id: "a", content: [{ type: "text", text }] },
    ] }, "s")
    const client = { sendMessages() {} }
    stream.subscribe(client)
    for (const delta of deltas) stream.handleEvent({ type: "session.text.delta", data: { assistantMessageID: "a", ordinal: 0, delta } })
    await Bun.sleep(0)
    assert.equal(stream.messages[0].parts[0].text, expected)
    stream.unsubscribe(client)
  }
})

test("shell completion outside the tail reconciles by shell ID and displays the output", async () => {
  const shell = { type: "shell", id: "m", shellID: "sh", command: "pwd", time: { created: 1 } }
  const rows = [shell, ...Array.from({ length: 7 }, (_, id) => ({ id: String(id), type: "user", text: "more" }))]
  const stream = new MessageStream({ readTranscript: (_, limit) => structuredClone(rows.slice(-limit)) }, "s")
  const client = { sendMessages() {} }
  stream.subscribe(client)
  await Bun.sleep(0)
  assert.equal(stream.messages[0].parts[0].state.status, "running")
  shell.time.completed = 2
  shell.output = { output: "/work" }
  stream.handleEvent({ type: "session.shell.ended", data: { shell: { id: "sh" } } })
  await stream.refresh()
  assert.equal(stream.messages[0].parts[0].state.output, "/work")
  assert.equal(stream.messages[0].parts[0].state.status, "completed")
  stream.unsubscribe(client)
})

test("a shared conversation streams tokens across an in-flight baseline without reading history per delta", async () => {
  const reads = []
  let resolve
  const stream = new MessageStream({ readTranscript(sid, limit) {
    reads.push([sid, limit])
    return new Promise((done) => { resolve = done })
  } }, "s")
  const received = []
  const client = { sendMessages: (messages) => received.push(messages) }
  const data = { assistantMessageID: "a", ordinal: 0 }
  stream.subscribe(client)
  stream.handleEvent({ type: "session.text.started", data })
  stream.handleEvent({ type: "session.text.delta", data: { ...data, delta: "hi" } })
  resolve([{ type: "assistant", id: "a", content: [{ type: "text", text: "hi" }] }])
  await Bun.sleep(0)
  assert.equal(received[0][0].parts[0].text, "hi")
  for (let i = 0; i < 100; i++) stream.handleEvent({ type: "session.text.delta", data: { ...data, delta: "!" } })
  await Bun.sleep(90)
  assert.equal(received.at(-1)[0].parts[0].text, "hi" + "!".repeat(100))
  const other = { sendMessages: (messages) => assert.equal(messages, received.at(-1)) }
  stream.subscribe(other)
  stream.unsubscribe(other)
  assert.deepEqual(reads, [["s", 120]])
  stream.handleEvent({ type: "session.text.ended", data: { ...data, text: "done" } })
  stream.handleEvent({ type: "session.step.ended", data })
  const refreshed = stream.refresh()
  resolve([{ type: "assistant", id: "a", content: [{ type: "text", text: "done", native: { secret: true } }] }])
  await refreshed
  assert.deepEqual(received.at(-1)[0].parts[0], { type: "text", text: "done", id: "a:0" })
  assert.deepEqual(reads, [["s", 120], ["s", 6]])
  stream.unsubscribe(client)
})

test("reconnecting before the first transcript invalidates independently loaded changes", async () => {
  const signals = []
  const stream = new MessageStream({ readTranscript: () => [] }, "s")
  const client = { sendSignal: (type) => signals.push(type), sendMessages() {} }
  stream.subscribe(client)
  stream.reconnect()
  stream.unsubscribe(client)
  assert.deepEqual(signals, ["changes-invalidated"])
})

test("upstream reconnect replaces missed rows and ignores an older in-flight response", async () => {
  const reads = []
  let resolve
  const stream = new MessageStream({ readTranscript(sid, limit) {
    reads.push(limit)
    return new Promise((done) => { resolve = done })
  } }, "s")
  const received = []
  const signals = []
  const client = { sendMessages: (messages) => received.push(messages), sendSignal: (type) => signals.push(type) }
  stream.subscribe(client)
  resolve([{ type: "user", id: "u", text: "start" }])
  await Bun.sleep(0)
  const pending = stream.refresh()
  stream.handleEvent({ type: "session.reasoning.delta", data: { assistantMessageID: "a", ordinal: 0, delta: "thinking" } })
  stream.reconnect()
  assert.deepEqual(signals, ["changes-invalidated"])
  resolve([{ type: "user", id: "v", text: "stale" }])
  await pending
  assert.equal(received.length, 1)
  const repair = stream.refresh()
  resolve([{ type: "user", id: "u", text: "missed edit" }])
  await repair
  assert.deepEqual(reads, [120, 6, 120])
  assert.deepEqual(received.at(-1).map((row) => row.parts[0].text), ["missed edit"])
  stream.unsubscribe(client)
})

test("tool changes reconcile on the next read, without input token reads or duplicate output", async () => {
  const rows = [{ id: "a", type: "assistant", content: [] }]
  const stream = new MessageStream({ readTranscript: () => structuredClone(rows) }, "s")
  const client = { sendMessages() {} }
  stream.subscribe(client)
  await Bun.sleep(0)
  stream.handleEvent({ type: "session.tool.input.delta", data: { assistantMessageID: "a", delta: "a" } })
  assert.equal(stream.dirty, false)
  rows[0].content.push({ type: "tool", name: "bash", state: {
    status: "completed", input: { command: "pwd" }, metadata: { large: "data" }, content: [{ type: "text", text: "result" }],
  } })
  stream.handleEvent({ type: "session.tool.success", data: { assistantMessageID: "a" } })
  assert.equal(stream.dirty, true)
  await stream.refresh()
  const tool = stream.messages[0].parts[0]
  assert.equal(tool.state.output, "result")
  assert.equal(tool.state.input.command, "pwd")
  assert.equal(tool.state.content, undefined)
  assert.equal(tool.state.metadata, undefined)
  stream.unsubscribe(client)
})
