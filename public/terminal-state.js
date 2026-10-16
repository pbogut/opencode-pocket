export function connectedTerminal(instance, terminalId = "", sessionId = "") {
  const live = (instance?.terminals || []).filter((terminal) => terminal.connected)
  if (terminalId) return live.find((terminal) => terminal.instanceNonce === terminalId) || null
  const matching = live.filter((terminal) => terminal.route === "session" && terminal.sessionId === sessionId)
  return matching.length === 1 ? matching[0] : live.length === 1 ? live[0] : null
}

export function terminalCards(instances, sessions) {
  return instances.flatMap((instance) => {
    const live = (instance.terminals || []).filter((terminal) => terminal.connected)
    if (!live.length) return [instance]
    const newest = sessions.filter((session) => session.instanceId === instance.id && !session.parentID)
      .sort((a, b) => (b.time?.updated || b.time?.created || 0) - (a.time?.updated || a.time?.created || 0))[0]
    return live.map((terminal, index) => {
      let session = sessions.find((item) => item.instanceId === instance.id && item.id === terminal.sessionId)
      const seen = new Set()
      while (session?.parentID && !seen.has(session.id)) {
        seen.add(session.id)
        session = sessions.find((item) => item.instanceId === instance.id && item.id === session.parentID)
      }
      return {
        ...instance, tui: terminal, terminalId: terminal.instanceNonce, terminalLabel: `Terminal ${index + 1}`,
        path: { directory: terminal.directory || instance.path?.directory },
        activeSessionId: session?.id || newest?.id || "",
      }
    })
  })
}
