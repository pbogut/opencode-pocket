import { SSEClient } from "../packages/opencode-pocket-plugin/sse-client.js"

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

export class StateClient extends SSEClient {
  state = {}

  sendState(next) {
    this.sendLatest(this.state, next, (previous, current) => this.incremental && previous
      ? statePatch(previous, current)
      : sseEvent("state", this.incremental ? { ...current.snapshot, streamId: this.id } : current.snapshot))
  }

  // Coalesce blocked snapshots against the last successful write.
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
