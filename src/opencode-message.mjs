function timeRange(time, completed) {
  return { start: time?.created, ...(time?.completed || completed ? { end: time?.completed || completed } : {}) }
}

function contentText(content) {
  return (content || []).filter((item) => item.type === "text").map((item) => item.text).join("\n")
}

// Pocket's presentation model keeps rendering independent of the server transcript schema.
export function conversationMessages(messages, session = {}) {
  let agent = ""
  let model = null
  let prompt = ""
  let turn = ""
  let waitingUsers = []
  const result = []
  for (const message of messages) {
    if (message.type === "agent-switched") agent = message.agent
    if (message.type === "model-switched") model = message.model
    if (message.type === "idle") { turn = ""; waitingUsers = []; continue }
    if (message.type === "user") { prompt = message.id; turn ||= prompt }
    const info = {
      id: message.id,
      sessionID: session.id,
      role: message.type === "user" ? "user" : "assistant",
      time: message.time,
      agent: message.agent || agent,
      ...(message.type === "assistant" ? { parentID: turn || prompt, cost: message.cost, tokens: message.tokens } : {}),
    }
    const selected = message.model || model
    if (selected) {
      info.model = { providerID: selected.providerID, modelID: selected.id, ...(selected.variant ? { variant: selected.variant } : {}) }
      info.providerID = selected.providerID
      info.modelID = selected.id
    }
    if (message.type === "user") waitingUsers.push(info)
    if (message.type === "assistant") {
      // A page can start after the selection records. The next provider step
      // still identifies the agent/model that actually received each prompt.
      for (const user of waitingUsers) {
        if (info.agent) user.agent = info.agent
        if (info.model) user.model = info.model
      }
      waitingUsers = []
      agent = info.agent || agent
      model = message.model || model
    }
    let parts = []
    if (message.type === "user") {
      parts = [{ type: "text", text: message.text }, ...(message.files || []).map((file) => ({
        type: "file", mime: file.mime, filename: file.name, url: `data:${file.mime};base64,${file.data}`,
      }))]
    } else if (message.type === "assistant") {
      parts = (message.content || []).map((part, index) => {
        const id = `${message.id}:${index}`
        if (part.type === "tool") return {
          type: "tool", id, callID: part.id, tool: part.name,
          state: {
            ...part.state,
            output: contentText(part.state.content),
            ...(part.state.error ? { error: part.state.error.message || JSON.stringify(part.state.error) } : {}),
            time: timeRange(part.time),
          },
        }
        return { ...part, id, ...(part.type === "reasoning" ? { time: timeRange(part.time, message.time?.completed) } : {}) }
      })
      if (message.snapshot?.files?.length) parts.push({ type: "patch", files: message.snapshot.files })
      if (message.error) parts.push({ type: "text", text: message.error.message || JSON.stringify(message.error) })
    } else if (message.type === "compaction") {
      parts = [{ type: "text", text: message.status === "failed" ? "Compaction failed" : message.summary || "Compacting conversation…" }]
    } else if (message.type === "shell") {
      parts = [{ type: "tool", tool: "bash", state: {
        status: message.time?.completed ? message.exit ? "error" : "completed" : "running",
        input: { command: message.command }, output: message.output?.output ?? message.output?.text ?? "", time: timeRange(message.time),
      } }]
    } else if (message.type === "system" || message.type === "synthetic" || message.type === "skill") {
      parts = [{ type: "text", text: message.description || message.text }]
    }
    if (parts.length) result.push({ info, parts })
  }
  return result
}
