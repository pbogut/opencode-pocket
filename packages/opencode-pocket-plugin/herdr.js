import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)
const text = (value) => typeof value === "string" ? value.trim() : ""

async function lookupTerminal(terminalId, execute) {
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
            folder: space.folder,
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
    const { address, labels, cwd } = JSON.parse(stdout)
    if (address === terminalId) {
      const terminalLabel = text(labels?.where)
      const spaceId = text(labels?.["herdr.space"])
      // The core's display label can contain separators in either name.
      const [spaceName, tabName, extra] = terminalLabel.split(" / ").map(text)
      if (spaceId && spaceName && tabName && extra === undefined) {
        return { folder: labels["pbogut.oc.folder"] || cwd, herdr: { spaceId, spaceName, tabName } }
      }
      return { terminalLabel }
    }
  } catch {
    // Herdr is optional. Its availability must not affect TUI reporting.
  }
  return { terminalLabel: "" }
}

async function projectDetails(spaceId, folder, execute, read) {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  const home = process.env.HERDR_APP_HOME || join(config, "herdr-app")
  const shared = JSON.parse(await read(join(home, "shared.json"), "utf8"))
  const rows = shared["pbogut.spaces.rows"]
  const spaceOrder = rows?.findIndex((row) => row?.id === spaceId)
  const row = rows?.[spaceOrder]
  if (!row || !text(row.name)) return

  const details = { projectName: text(row.name), spaceOrder }
  if (/^#[0-9a-f]{6}$/i.test(text(row.icon?.color))) details.color = row.icon.color
  if (text(row.branch)) details.branch = text(row.branch)
  const projects = shared["pbogut.projects.spaces"]
  if (projects?.[spaceId] !== true) return details

  // Match the Spaces mod's repository identity without publishing local paths.
  if (isAbsolute(text(folder))) {
    try {
      const { stdout } = await execute("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
        cwd: folder, timeout: 1_000,
      })
      if (isAbsolute(stdout)) details.projectId = createHash("sha256").update(stdout).digest("hex")
    } catch {
      // Without a repository ID, keep same-named projects separate.
    }
  }
  // The mod supplies childName only for a recognized worktree. Its visual
  // depth can be zero when the parent is in another folder.
  if (text(row.childName)) {
    const fork = Object.values(shared["pbogut.projects.forks"] ?? {}).find((item) => item?.space === spaceId)
    if (text(fork?.parentSpace) && !fork.archived && projects[fork.parentSpace] === true) {
      details.parentSpaceId = text(fork.parentSpace)
      details.childName = text(row.childName)
      if (!details.branch && text(fork.branch)) details.branch = text(fork.branch)
    }
  }
  return details
}

export async function herdrTerminal(terminalId, execute = run, read = readFile) {
  if (!terminalId) return { terminalLabel: "" }
  const { terminalLabel, herdr, folder } = await lookupTerminal(terminalId, execute)
  if (!herdr) return { terminalLabel }
  const details = await projectDetails(herdr.spaceId, folder, execute, read).catch(() => undefined)
  return {
    terminalLabel: `${herdr.spaceName} / ${herdr.tabName}`,
    herdr: { ...herdr, ...details },
  }
}
