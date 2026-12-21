import { visibleMessageParts } from "./model-state.js"

function isShell(name) {
  return name === "shell" || name === "bash"
}

export function shellInput(name, input) {
  if (!isShell(name)) return null
  const { command, ...options } = input
  const text = Array.isArray(command) ? command.join(" ") : command
  if (typeof text !== "string" || !text) return null
  return { command: text, options: Object.keys(options).length ? options : null }
}

function isActivity(part) {
  if (part?.type === "reasoning" || part?.type === "patch") return true
  if (part?.type !== "tool" || part.state?.error) return false
  // The transcript adapter gives assistant tools part IDs. A user's !command
  // is a standalone bash record with only a message ID.
  if (part.tool === "bash" && !part.id && !part.callID) return false
  return ["pending", "streaming", "running", "completed"].includes(part.state?.status || "pending")
}

// Each block starts in its original message. A run can continue into the
// next assistant message, but every item keeps its own source for detail keys.
export function messageRows(messages) {
  const rows = []
  let run
  for (const message of messages) {
    const info = message.info || message
    const blocks = []
    if (info.role !== "assistant") run = null
    for (const [index, part] of visibleMessageParts(message).entries()) {
      const item = { message, part, index }
      if (info.role === "assistant" && isActivity(part)) {
        if (!run) {
          run = []
          blocks.push({ activity: run })
        }
        run.push(item)
      } else {
        run = null
        blocks.push(item)
      }
    }
    if (blocks.length) rows.push({ info, blocks })
  }
  return rows
}

export function activitySummary(items) {
  const counts = { command: 0, edit: 0, thought: 0, read: 0, tool: 0 }
  const active = []
  let files
  for (const { part } of items) {
    if (part.type === "patch") {
      files ??= new Set()
      for (const file of Array.isArray(part.files) ? part.files : []) files.add(file)
      continue
    }
    if (part.type === "reasoning") {
      if (Number.isFinite(part.time?.end)) counts.thought++
      else active.push("Thinking")
      continue
    }
    const name = part.tool || part.name || "tool"
    if (part.state?.status !== "completed") active.push(name)
    else if (isShell(name)) counts.command++
    else if (["edit", "write", "patch", "apply_patch"].includes(name)) counts.edit++
    else if (name === "read") counts.read++
    else counts.tool++
  }
  const completed = Object.entries(counts).filter(([, count]) => count)
    .map(([label, count]) => `${count} ${label}${count === 1 ? "" : "s"}`)
  if (files) completed.push(files.size ? `${files.size} ${files.size === 1 ? "file" : "files"} changed` : "Changes")
  return { completed: completed.join(", "), active }
}
