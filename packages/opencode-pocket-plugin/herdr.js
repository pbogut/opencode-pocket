import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)
const text = (value) => typeof value === "string" ? value.trim() : ""
const projectId = (gitOutput) => createHash("sha256").update(gitOutput).digest("hex")

async function lookupTerminal(terminalId, directory, execute) {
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
            spaces,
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
        // Either cwd or the resume label can already point at the parent.
        const folder = tabName === "oc-integrate"
          ? [labels["pbogut.oc.folder"], cwd, labels["pbogut.oc.resume-dir"]].find((path) => path && path !== directory)
          : labels["pbogut.oc.folder"] || cwd
        return { folder, herdr: { spaceId, spaceName, tabName } }
      }
      return { terminalLabel }
    }
  } catch {
    // Herdr is optional. Its availability must not affect TUI reporting.
  }
  return { terminalLabel: "" }
}

// Several generations of worktrees can open before the sidebar refreshes.
// Inherit only the display fields. Nesting still uses the immediate parent.
function ancestorRow(fork, forks, projects, rows) {
  const seen = new Set()
  while (text(fork.parentSpace) && !seen.has(fork)) {
    seen.add(fork)
    const row = rows.find((item) => item?.id === fork.parentSpace)
    if (projects?.[fork.parentSpace] === true && text(row?.name)) return row
    const parents = forks.filter((f) => f.commonDir === fork.commonDir
      && (f.space ? f.space === fork.parentSpace : fork.parentIdentity && f.identity === fork.parentIdentity))
    if (parents.length !== 1) return
    fork = parents[0]
  }
}

// A worktree can be registered before Herdr saves its space ID or sidebar row.
// Only recover a unique local checkout. A branch label alone can be reused.
async function pendingWorktree({ herdr, folder, spaces }, fork, parent, execute) {
  if (!isAbsolute(text(folder)) || !text(fork.name) || !parent) return
  if (fork.space && fork.space !== herdr.spaceId) return
  if (spaces) {
    const local = spaces.filter((space) => !space.machine && space.folder === folder)
    if (local.length !== 1 || local[0].id !== herdr.spaceId) return
  }
  const { stdout } = await execute("git", ["rev-parse", "--path-format=absolute", "--git-common-dir", "--git-dir", "--abbrev-ref", "HEAD"], {
    cwd: folder, timeout: 1_000,
  })
  const [commonDir, gitDir, branch] = stdout.split("\n")
  if (!isAbsolute(commonDir) || commonDir !== fork.commonDir || !branch || branch !== fork.branch) return
  if (fork.identity) {
    const info = await stat(gitDir, { bigint: true })
    if (`${info.dev}:${info.ino}:${info.birthtimeNs}` !== fork.identity) return
  }
  return {
    ...projectDisplay(parent), projectId: projectId(`${commonDir}\n`), branch,
    parentSpaceId: fork.parentSpace, childName: text(fork.name),
  }
}

function projectDisplay(row) {
  const details = { projectName: text(row.name) }
  if (/^#[0-9a-f]{6}$/i.test(text(row.icon?.color))) details.color = row.icon.color
  return details
}

async function missingCheckout(folder) {
  if (!isAbsolute(text(folder))) return false
  try {
    await stat(folder)
    return false
  } catch (error) {
    return error.code === "ENOENT"
  }
}

async function projectDetails(terminal, directory, execute, read) {
  const { herdr: { spaceId, tabName }, folder } = terminal
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  const home = process.env.HERDR_APP_HOME || join(config, "herdr-app")
  const shared = JSON.parse(await read(join(home, "shared.json"), "utf8"))
  const rows = shared["pbogut.spaces.rows"] ?? []
  const projects = shared["pbogut.projects.spaces"]
  const forks = Object.values(shared["pbogut.projects.forks"] ?? {}).filter((f) => f && !f.archived)
  const spaceOrder = rows.findIndex((row) => row?.id === spaceId)
  const row = rows[spaceOrder]
  const fork = forks.find((item) => item.space === spaceId)
  const childName = text(row?.childName)
  const registered = projects?.[spaceId] === true
  const matches = folder ? forks.filter((f) => f.folder === folder) : []
  if (matches.length === 1 && (!fork || !childName || !registered)) {
    const parent = ancestorRow(matches[0], forks, projects, rows)
    const pending = await pendingWorktree(terminal, matches[0], parent, execute).catch(() => undefined)
    if (pending) return row ? { ...pending, spaceOrder } : pending
  }

  // Integration runs in the parent checkout. Herdr can keep its tab and
  // sidebar row after removing the child's registration and worktree.
  const orphan = tabName === "oc-integrate" && projects && !fork && !matches.length
    && (childName || (!row && await missingCheckout(folder)))
  if (!orphan && !text(row?.name)) return
  const details = row ? { ...projectDisplay(row), spaceOrder } : {}
  if (text(row?.branch)) details.branch = text(row.branch)
  if (!orphan && !registered) return details

  // Match the Spaces mod's repository identity without publishing local paths.
  const checkout = tabName === "oc-integrate" && (orphan || !folder) ? directory : folder
  if (isAbsolute(text(checkout))) {
    try {
      const { stdout } = await execute("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
        cwd: checkout, timeout: 1_000,
      })
      if (isAbsolute(stdout)) details.projectId = projectId(stdout)
    } catch {
      // Without a repository ID, keep same-named projects separate.
    }
  }
  // The mod supplies childName only for a recognized worktree. Its visual
  // depth can be zero when the parent is in another folder.
  if (orphan && childName) {
    details.childName = childName
  } else if (childName && text(fork?.parentSpace) && projects[fork.parentSpace] === true) {
    details.parentSpaceId = text(fork.parentSpace)
    details.childName = childName
    if (!details.branch && text(fork.branch)) details.branch = text(fork.branch)
  }
  return details
}

export async function herdrTerminal(terminalId, { directory, execute = run, read = readFile } = {}) {
  if (!terminalId) return { terminalLabel: "" }
  const terminal = await lookupTerminal(terminalId, directory, execute)
  const { terminalLabel, herdr } = terminal
  if (!herdr) return { terminalLabel }
  const details = await projectDetails(terminal, directory, execute, read).catch(() => undefined)
  return {
    terminalLabel: `${herdr.spaceName} / ${herdr.tabName}`,
    herdr: { ...herdr, ...details },
  }
}
