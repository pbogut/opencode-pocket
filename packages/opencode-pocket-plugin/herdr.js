import { execFile } from "node:child_process"
import { promisify } from "node:util"

const run = promisify(execFile)
const text = (value) => typeof value === "string" ? value.trim() : ""

export async function herdrTerminal(terminalId, execute = run) {
  if (!terminalId) return { terminalLabel: "" }
  try {
    const { stdout } = await execute("herdr-app", ["ls"], { timeout: 1_000 })
    const { spaces } = JSON.parse(stdout)
    for (const [spaceOrder, space] of spaces.entries()) {
      for (const [tabOrder, tab] of space.tabs.entries()) {
        if (!tab.terminals.some((pane) => pane.terminal === terminalId)) continue
        const spaceId = text(space.id)
        const spaceName = text(space.name)
        const tabName = text(tab.name)
        if (spaceId && spaceName && tabName) {
          return {
            terminalLabel: `${spaceName} / ${tabName}`,
            herdr: { spaceId, spaceName, tabName, spaceOrder, tabOrder },
          }
        }
      }
    }
  } catch {
    // Terminals can outlive the desktop window.
  }

  try {
    const { stdout } = await execute("hc", ["get", "--json", "--", terminalId], { timeout: 1_000 })
    const { address, labels } = JSON.parse(stdout)
    if (address === terminalId) {
      const terminalLabel = text(labels?.where)
      const spaceId = text(labels?.["herdr.space"])
      // The core's display label can contain separators in either name.
      const [spaceName, tabName, extra] = terminalLabel.split(" / ").map(text)
      if (spaceId && spaceName && tabName && extra === undefined) {
        return { terminalLabel, herdr: { spaceId, spaceName, tabName } }
      }
      return { terminalLabel }
    }
  } catch {
    // Herdr is optional. Its availability must not affect TUI reporting.
  }
  return { terminalLabel: "" }
}
