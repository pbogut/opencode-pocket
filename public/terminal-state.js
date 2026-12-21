import { indexSessions, sessionKey } from "./event-stream.js"

export function selectionPending(terminal, selection) {
  // A later route can supersede the requested one before the browser sees it.
  // Heartbeats and renames advance sequence but leave routeSequence unchanged.
  return terminal?.connected && terminal.route === "session"
    && terminal.sessionId !== selection.sessionId && terminal.routeSequence === selection.routeSequence
}

export function connectedTerminal(instance, terminalId = "", sessionId = "", sessions = []) {
  const live = (instance?.terminals || []).filter((terminal) => terminal.connected)
  if (terminalId) return live.find((terminal) => terminal.instanceNonce === terminalId) || null
  if (Array.isArray(sessions)) sessions = indexSessions(sessions)
  const matching = sessionId ? live.filter((terminal) => terminal.route === "session"
    && (terminal.sessionId === sessionId || terminalRootId(terminal, sessions, instance.id) === sessionId)) : live
  return matching.length === 1 ? matching[0] : null
}

// Only a bare conversation link may infer a terminal. An empty terminal ID
// in browser history records an explicit choice to stay independent.
export function routeTerminal(instance, navigation, sessionId, sessions) {
  if (!instance) return null
  if (!navigation) return connectedTerminal(instance, "", sessionId, sessions)
  if (navigation.instanceId !== instance.id || !navigation.terminalId) return null
  return connectedTerminal(instance, navigation.terminalId)
}

export function terminalRootId(terminal, sessions, instanceId) {
  if (terminal.route !== "session") return ""
  if (Array.isArray(sessions)) sessions = indexSessions(sessions)
  const seen = new Set()
  let id = terminal.sessionId
  while (id && !seen.has(id)) {
    seen.add(id)
    const session = sessions.get(sessionKey(instanceId, id))
    if (!session) return ""
    const parent = session.parentID || session.parentId
    if (!parent) return id
    id = parent
  }
  return ""
}

export function recentRootSessions(sessions, instanceId, directory) {
  // Only servers without terminals have an unrestricted picker.
  if (directory === "") return []
  return sessions
    .filter((session) => session.instanceId === instanceId && !session.parentID && !session.parentId)
    .filter((session) => directory === undefined || session.directory === directory)
    .sort((a, b) => (b.time?.updated || b.time?.created || 0) - (a.time?.updated || a.time?.created || 0))
    .slice(0, 10)
}

export function terminalCards(instances, sessions) {
  if (Array.isArray(sessions)) sessions = indexSessions(sessions)
  return instances.flatMap((instance) => {
    const live = (instance.terminals || []).filter((terminal) => terminal.connected)
    if (!live.length) return [instance]
    return live.map((terminal, index) => ({
      ...instance, tui: terminal, terminalId: terminal.instanceNonce, terminalLabel: terminal.terminalLabel || `Terminal ${index + 1}`,
      path: { directory: terminal.directory || instance.path?.directory },
      activeSessionId: terminalRootId(terminal, sessions, instance.id),
    }))
  })
}
