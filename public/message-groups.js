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

function completedActivity(part) {
  if (part?.type === "reasoning") return Number.isFinite(part.time?.end)
  // The transcript adapter gives assistant tools part IDs. A user's !command
  // is a standalone bash record with only a message ID.
  if (part?.tool === "bash" && !part.id && !part.callID) return false
  return part?.type === "tool" && part.state?.status === "completed" && !part.state.error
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
      if (info.role === "assistant" && completedActivity(part)) {
        if (!run) {
          run = []
          blocks.push(run)
        }
        run.push(item)
      } else {
        run = null
        blocks.push([item])
      }
    }
    if (blocks.length) rows.push({ info, blocks })
  }
  return rows
}

export function activitySummary(items) {
  const counts = { command: 0, edit: 0, thought: 0, read: 0, tool: 0 }
  for (const { part } of items) {
    const name = part.tool || part.name
    if (part.type === "reasoning") counts.thought++
    else if (isShell(name)) counts.command++
    else if (["edit", "write", "patch", "apply_patch"].includes(name)) counts.edit++
    else if (name === "read") counts.read++
    else counts.tool++
  }
  return Object.entries(counts).filter(([, count]) => count)
    .map(([label, count]) => `${count} ${label}${count === 1 ? "" : "s"}`).join(", ")
}
