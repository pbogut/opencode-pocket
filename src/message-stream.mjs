import { conversationMessages } from "./opencode-message.mjs"

const WINDOW = 120
const TAIL = 6
const finishEvents = new Set([
  "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted",
  "session.step.ended", "session.step.failed", "session.idle",
])
const transcriptEvents = new Set([
  ...finishEvents, "session.step.started", "session.execution.started",
  "session.tool.input.started", "session.tool.called", "session.tool.success", "session.tool.failed",
  "session.inbox.delivered", "session.shell.started", "session.shell.ended", "session.synthetic", "session.skill.activated",
  "session.compaction.started", "session.compaction.ended", "session.compaction.failed",
])

// Keep turn boundaries and selection records until after merging. They aren't
// visible messages, but the transcript adapter needs them to resolve prompts.
export async function readWindow(bridge, sid, previous, changed = new Set()) {
  if (!previous) return bridge.readTranscript(sid, WINDOW)
  const tail = await bridge.readTranscript(sid, TAIL)
  if (tail.length < TAIL) return tail
  const overlap = previous.findIndex((row) => row.id === tail[0].id)
  // An older tool can finish after newer messages have pushed it out of the
  // tail. In that case the prefix isn't safe to reuse, even with an overlap.
  if (overlap < 0 || previous.slice(0, overlap).some((row) => changed.has(row.id) || changed.has(row.shellID))) {
    return bridge.readTranscript(sid, WINDOW)
  }
  return [...previous.slice(0, overlap), ...tail].slice(-WINDOW)
}

// A read started mid-step can include some of the buffered stream. Find the
// longest suffix of the read that matches a prefix of those deltas, including
// repeated runs. Only the last deltas.length characters can overlap.
function joinInitialText(text, deltas) {
  if (!deltas || text.endsWith(deltas)) return text
  const prefix = new Uint32Array(deltas.length)
  let matched = 0
  for (let i = 1; i < deltas.length; i++) {
    while (matched && deltas[i] !== deltas[matched]) matched = prefix[matched - 1]
    if (deltas[i] === deltas[matched]) matched++
    prefix[i] = matched
  }
  matched = 0
  for (let i = Math.max(0, text.length - deltas.length); i < text.length; i++) {
    while (matched && text[i] !== deltas[matched]) matched = prefix[matched - 1]
    if (text[i] === deltas[matched]) matched++
  }
  return text + deltas.slice(matched)
}

// The browser uses the formatted output, not the duplicate tool content or
// provider-specific metadata from the upstream transcript.
function displayMessages(rows, sid) {
  const messages = conversationMessages(rows, { id: sid })
  for (const { parts } of messages) {
    for (const part of parts) {
      delete part.native
      if (part.type !== "tool") continue
      const { status, input, title, time, output, error } = part.state
      part.state = { status, input, title, time, output, error }
    }
  }
  return messages
}

export function withLiveParts(messages, live, sid) {
  if (!live.size) return messages
  const next = [...messages]
  for (const { id, ordinal, type, text, time } of live.values()) {
    let index = next.findIndex((message) => message.info.id === id)
    if (index < 0) index = next.length
    const message = next[index] || { info: { id, sessionID: sid, role: "assistant" }, parts: [] }
    const parts = [...message.parts]
    const slot = parts[ordinal]?.type === type ? ordinal : parts.length
    parts[slot] = { type, id: `${id}:${slot}`, text, ...(time ? { time } : {}) }
    next[index] = { info: message.info, parts }
  }
  return next
}

export class MessageStream {
  constructor(bridge, sid, instanceId, onEmpty = () => {}) {
    this.bridge = bridge
    this.sid = sid
    this.instanceId = instanceId
    this.onEmpty = onEmpty
    this.connected = bridge.connected
    this.clients = new Set()
    this.live = new Map()
    this.changed = new Set()
    this.full = true
  }

  subscribe(client) {
    this.clients.add(client)
    if (this.messages) client.sendMessages(this.messages)
    else if (!this.loading) void this.refresh()
  }

  unsubscribe(client) {
    this.clients.delete(client)
    if (this.clients.size) return
    clearTimeout(this.publishTimer)
    clearTimeout(this.refreshTimer)
    this.onEmpty()
  }

  publish() {
    clearTimeout(this.publishTimer)
    this.publishTimer = null
    if (!this.base) return
    this.messages = withLiveParts(this.base, this.live, this.sid)
    for (const client of this.clients) client.sendMessages(this.messages)
  }

  scheduleRefresh(full = false, delay = 100) {
    this.full ||= full
    this.dirty = true
    if (!this.loading && !this.refreshTimer && this.clients.size) {
      this.refreshTimer = setTimeout(() => this.refresh(), delay)
    }
  }

  async refresh() {
    clearTimeout(this.refreshTimer)
    this.refreshTimer = null
    this.loading = true
    this.dirty = false
    const previous = this.full ? null : this.rows
    const changed = this.changed
    this.changed = new Set()
    this.full = false
    // An event received during this read belongs to the next reconciliation.
    const finished = [...this.live].filter(([, part]) => part.finished)
    let retry = false
    try {
      const rows = await readWindow(this.bridge, this.sid, previous, changed)
      if (!this.clients.size || this.full) return
      this.rows = rows
      this.base = displayMessages(rows, this.sid)
      for (const [key, part] of finished) if (this.live.get(key) === part) this.live.delete(key)
      // We may have joined mid-step and received a delta before the first
      // transcript read returned. Preserve any prefix already in that read.
      for (const part of this.live.values()) {
        if (!part.needsPrefix) continue
        const existing = this.base.find((row) => row.info.id === part.id)?.parts[part.ordinal]
        if (existing?.type === part.type && existing.text) {
          part.text = joinInitialText(existing.text, part.text)
        }
        part.needsPrefix = false
      }
      this.publish()
    } catch {
      retry = true
      this.full = true
      for (const client of this.clients) client.sendSignal("message-error")
    } finally {
      this.loading = false
      if (retry || this.dirty) this.scheduleRefresh(false, retry ? 2000 : 100)
    }
  }

  reconnect() {
    // Changes and expanded diffs can load before the first transcript.
    for (const client of this.clients) client.sendSignal("changes-invalidated")
    this.live.clear()
    this.base = null
    this.messages = null
    this.scheduleRefresh(true)
  }

  handleEvent({ type, data, created }) {
    const fragment = /^session\.(text|reasoning)\.(started|delta|ended)$/.exec(type)
    const id = data?.assistantMessageID
    if (fragment && id && Number.isSafeInteger(data.ordinal)) {
      const [, kind, action] = fragment
      const key = `${id}:${kind}:${data.ordinal}`
      const current = this.live.get(key)
      const existing = this.base?.find((row) => row.info.id === id)?.parts[data.ordinal]
      const initial = existing?.type === kind ? existing.text : ""
      const text = action === "ended" ? data.text : action === "started" ? "" : (current?.text ?? initial) + data.delta
      const time = kind === "reasoning"
        ? { start: current?.time?.start ?? existing?.time?.start ?? created, ...(action === "ended" ? { end: created } : {}) }
        : undefined
      const needsPrefix = action === "delta" && (current?.needsPrefix ?? !this.base)
      this.live.set(key, { id, ordinal: data.ordinal, type: kind, text, time, needsPrefix, finished: action === "ended" })
      if (!this.publishTimer) this.publishTimer = setTimeout(() => this.publish(), 60)
      if (action === "ended") {
        this.changed.add(id)
        this.scheduleRefresh()
      }
      return
    }
    if (type.startsWith("session.revert.")) return this.reconnect()
    if (finishEvents.has(type)) {
      for (const part of this.live.values()) if (!id || part.id === id) part.finished = true
    }
    if (fragment || transcriptEvents.has(type) || type === "session.message.content.updated") {
      const changed = id || data?.messageID || data?.shell?.id
      if (changed) this.changed.add(changed)
      this.scheduleRefresh()
    }
  }
}
