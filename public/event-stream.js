export function applyMessagePatch(messages, patch) {
  const byId = new Map(messages.map((message) => [message.info.id, message]))
  for (const change of patch.changes || []) {
    const before = byId.get(change.id)
    const parts = [...(before?.parts || [])]
    if (change.length !== undefined) parts.length = change.length
    for (const [index, part] of change.parts || []) parts[index] = part
    for (const [index, text] of change.append || []) {
      parts[index] = { ...parts[index], text: parts[index].text + text }
    }
    byId.set(change.id, { info: change.info || before.info, parts })
  }
  return patch.order ? patch.order.map((id) => byId.get(id)) : [...byId.values()]
}

export function sessionKey(instanceId, id) {
  return JSON.stringify([instanceId, id])
}

export function indexSessions(sessions) {
  const index = new Map()
  for (const session of sessions) index.set(sessionKey(session.instanceId, session.id), session)
  return index
}

export function applyStatePatch(snapshot, index, patch) {
  const { sessions = [], removed = [], ...metadata } = patch
  const next = { ...snapshot, ...metadata }
  if (sessions.length || removed.length) {
    for (const [instanceId, id] of removed) index.delete(sessionKey(instanceId, id))
    for (const row of sessions) index.set(sessionKey(row.instanceId, row.id), row)
    const updated = (row) => row.time?.updated || row.time?.created || 0
    next.sessions = [...index.values()].sort((a, b) => updated(b) - updated(a))
  }
  return next
}

export function createEventStream(createSource, listeners) {
  let source = null
  let generation = 0
  let retryTimer

  function connect() {
    if (source) return false
    const next = createSource()
    const currentGeneration = ++generation
    source = next

    // EventSource retries network interruptions itself. A failed HTTP response
    // can leave it permanently CLOSED, so retry those while still subscribed.
    next.addEventListener("error", () => {
      if (source !== next || next.readyState !== 2) return
      clearTimeout(retryTimer)
      retryTimer = setTimeout(() => {
        disconnect()
        connect()
      }, 3000)
    })
    for (const [type, listener] of Object.entries(listeners)) {
      next.addEventListener(type, (event) => {
        if (source !== next || generation !== currentGeneration) return
        listener(event)
      })
    }
    return true
  }

  function disconnect() {
    clearTimeout(retryTimer)
    if (!source) return false
    const previous = source
    source = null
    generation += 1
    previous.close()
    return true
  }

  return { connect, disconnect }
}

export function createLatestRequest(request) {
  let active = null

  function cancel() {
    const previous = active
    active = null
    previous?.abort()
  }

  async function run(...args) {
    cancel()
    const controller = new AbortController()
    active = controller
    try {
      const result = await request(controller.signal, ...args)
      return active === controller ? result : undefined
    } catch (error) {
      if (active !== controller || error?.name === "AbortError") return undefined
      throw error
    } finally {
      if (active === controller) active = null
    }
  }

  return { run, cancel }
}
