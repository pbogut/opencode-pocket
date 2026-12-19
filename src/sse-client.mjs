import { SSEClient } from "../packages/opencode-pocket-plugin/sse-client.js"
import { isDeepStrictEqual } from "node:util"

export { SSEClient }

export function sseEvent(type, payload) {
  return `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`
}

export function indexState(snapshot) {
  const { sessions, ...metadata } = snapshot
  const rows = new Map()
  for (const session of sessions) {
    rows.set(JSON.stringify([session.instanceId, session.id]), JSON.stringify(session))
  }
  const fields = Object.fromEntries(Object.entries(metadata).map(([key, value]) => [key, JSON.stringify(value)]))
  return { snapshot, rows, fields }
}

function statePatch(previous, next) {
  const patch = {}
  for (const [key, value] of Object.entries(next.fields)) {
    if (previous.fields[key] !== value) patch[key] = next.snapshot[key]
  }
  for (const [key, row] of next.rows) {
    if (previous.rows.get(key) !== row) (patch.sessions ??= []).push(JSON.parse(row))
  }
  for (const key of previous.rows.keys()) {
    if (!next.rows.has(key)) (patch.removed ??= []).push(JSON.parse(key))
  }
  return Object.keys(patch).length ? sseEvent("state-patch", patch) : ""
}

export function messagePatch(previous, next, generation) {
  const byId = new Map(previous.map((message) => [message.info.id, message]))
  const patch = { generation }
  if (next.length !== previous.length || next.some((message, i) => previous[i].info.id !== message.info.id)) {
    patch.order = next.map((message) => message.info.id)
  }
  for (const message of next) {
    const { info, parts } = message
    const before = byId.get(info.id)
    if (before === message) continue
    const change = { id: info.id }
    if (!isDeepStrictEqual(before?.info, info)) change.info = info
    if (before?.parts.length !== parts.length) change.length = parts.length
    for (let i = 0; i < parts.length; i++) {
      const old = before?.parts[i]
      const part = parts[i]
      if (isDeepStrictEqual(old, part)) continue
      if (typeof old?.text === "string" && typeof part.text === "string" && part.text.startsWith(old.text)
        && isDeepStrictEqual({ ...old, text: part.text }, part)) {
        (change.append ??= []).push([i, part.text.slice(old.text.length)])
      } else {
        (change.parts ??= []).push([i, part])
      }
    }
    if (change.info || change.length !== undefined || change.parts || change.append) (patch.changes ??= []).push(change)
  }
  return patch.changes || patch.order ? sseEvent("message-patch", patch) : ""
}

export class StateClient extends SSEClient {
  state = {}
  subscription = { generation: 0 }

  sendState(next) {
    this.sendLatest(this.state, next, (previous, current) => this.incremental && previous
      ? statePatch(previous, current)
      : sseEvent("state", this.incremental ? { ...current.snapshot, streamId: this.id } : current.snapshot))
  }

  watch(generation, stream) {
    if (generation <= this.subscription.generation || this.closed) return
    this.subscription.latest = null
    if (this.subscription.stream !== stream) this.subscription.stream?.unsubscribe(this)
    this.subscription = { generation, stream }
    stream?.subscribe(this)
  }

  unwatch() {
    const { stream, generation } = this.subscription
    this.subscription.latest = null
    this.subscription = { generation }
    stream?.unsubscribe(this)
  }

  sendMessages(next) {
    const { generation } = this.subscription
    this.sendLatest(this.subscription, next, (previous, current) => previous
      ? messagePatch(previous, current, generation)
      : sseEvent("messages", { generation, messages: current }))
  }

  sendSignal(type) {
    this.write(sseEvent(type, { generation: this.subscription.generation }))
  }

  // State and messages share a socket but have independent baselines. Keep
  // only the latest of each while blocked, then diff against the last write.
  sendLatest(channel, next, encode) {
    if (this.closed) return
    const queued = channel.latest
    channel.latest = next
    if (queued) return
    this.write(() => {
      const current = channel.latest
      if (!current) return ""
      channel.latest = null
      const frame = encode(channel.previous, current)
      channel.previous = current
      return frame
    })
  }
}
