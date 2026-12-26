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

function matchesSessionList(session, archived) {
  return !session.parentID && !session.parentId && (session.time?.archived != null) === archived
}

export function isListedSession(session) {
  return matchesSessionList(session, false)
}

function rootSessions(sessions, instanceId, { directory, archived = false } = {}) {
  if (directory === "") return []
  return sessions
    .filter((session) => session.instanceId === instanceId && matchesSessionList(session, archived))
    .filter((session) => directory === undefined || session.directory === directory)
}

function newestFirst(a, b) {
  return (b.time?.updated || b.time?.created || 0) - (a.time?.updated || a.time?.created || 0)
}

export function recentRootSessions(sessions, instanceId, directory) {
  return rootSessions(sessions, instanceId, { directory }).sort(newestFirst).slice(0, 10)
}

export function newSessionDirectories(instance, sessions, current, preferred) {
  const here = current?.instanceId === instance.id && isListedSession(current) ? current.directory : ""
  const fallback = instance.path?.directory || ""
  const recent = new Set()
  for (const session of rootSessions(sessions, instance.id).sort(newestFirst)) {
    if (session.directory) recent.add(session.directory)
    if (recent.size === 5) break
  }
  if (here) recent.add(here)
  if (fallback) recent.add(fallback)
  return { directory: preferred || here || fallback, choices: [...recent] }
}

export function serverSessionPage(sessions, instanceId, query, options = {}) {
  const { limit = 10, serverCount = 1, savedExpanded, searchExpanded = true, archived = false } = options
  const search = query.trim().toLowerCase()
  const expanded = search || archived ? searchExpanded : savedExpanded ?? serverCount === 1
  const matches = rootSessions(sessions, instanceId, { archived }).filter((session) =>
    !search || `${session.title || session.slug || session.id} ${session.directory || ""}`.toLowerCase().includes(search))
  const order = archived ? (a, b) => b.time.archived - a.time.archived : newestFirst
  return { expanded, count: matches.length, sessions: expanded ? matches.sort(order).slice(0, limit) : [] }
}

export function terminalName(instance, terminal) {
  if (terminal.terminalLabel) return terminal.terminalLabel
  const index = instance.terminals.filter((item) => item.connected).indexOf(terminal)
  return `Terminal ${index + 1}`
}

export function terminalCards(instances, sessions) {
  if (Array.isArray(sessions)) sessions = indexSessions(sessions)
  return instances.flatMap((instance) => {
    const live = (instance.terminals || []).filter((terminal) => terminal.connected)
    if (!live.length) return [instance]
    return live.map((terminal) => ({
      ...instance, tui: terminal, terminalId: terminal.instanceNonce, terminalLabel: terminalName(instance, terminal),
      path: { directory: terminal.directory || instance.path?.directory },
      activeSessionId: terminalRootId(terminal, sessions, instance.id),
    }))
  })
}

const byName = new Intl.Collator(undefined, { numeric: true })

function worktreeParent(space, byId) {
  const parent = byId.get(space.herdr.parentSpaceId)
  if (!parent || !space.herdr.childName) return
  // Ignore broken cycles in saved mod state so every terminal stays reachable.
  const seen = new Set([space])
  for (let node = parent; node; node = byId.get(node.herdr.parentSpaceId)) {
    if (seen.has(node)) return
    seen.add(node)
  }
  return parent
}

// A deleted child can leave an integration tab running in the parent.
// The plugin can still verify the checkout after the sidebar row disappears.
function placeIntegrationTabs(spaces) {
  for (const space of spaces) {
    const { herdr, terminals } = space
    if (herdr.tabName !== "oc-integrate" || !herdr.projectId || herdr.parentSpaceId) continue
    if (herdr.projectName && !herdr.childName) continue
    const { directory } = terminals[0].tui
    if (!directory || !terminals.every(({ tui }) => tui.herdr.tabName === "oc-integrate" && tui.directory === directory)) continue
    const matches = spaces.filter((target) => target.project && target.herdr.projectId === herdr.projectId
      && (!herdr.projectName || target.name === herdr.projectName)
      && target.terminals.some(({ tui }) => tui.directory === directory && tui.herdr.tabName !== "oc-integrate"))
    if (matches.length === 1) {
      matches[0].terminals.push(...terminals)
      space.terminals = []
    }
  }
}

function projectTree(key, spaces) {
  const byId = new Map(spaces.map((space) => [space.herdr.spaceId, space]))
  const roots = []
  for (const space of spaces) {
    const parent = worktreeParent(space, byId)
    if (parent) {
      space.name = space.herdr.childName
      parent.children.push(space)
    } else {
      roots.push(space)
    }
  }
  const [first] = roots
  if (roots.length === 1) return first
  const { name, color } = first
  for (const root of roots) root.name = root.branch || root.herdr.spaceName
  return { key, name, color, project: true, terminals: [], children: roots }
}

function countTerminals(group) {
  group.count = group.terminals.length
  for (const child of group.children) group.count += countTerminals(child)
  return group.count
}

function terminalSpace(terminals) {
  terminals.sort((a, b) => {
    const left = a.tui.herdr
    const right = b.tui.herdr
    return (left.tabOrder ?? Infinity) - (right.tabOrder ?? Infinity) || byName.compare(left.tabName, right.tabName)
  })
  // Tabs refresh independently; one can still know the project when another
  // tab's Git lookup failed or it only has core labels.
  const reports = terminals.map((card) => card.tui.herdr)
  const herdr = reports.find((r) => r.projectId && r.parentSpaceId)
    || reports.find((r) => r.projectId)
    || reports.find((r) => r.branch)
    || reports.find((r) => r.projectName)
    || reports[0]
  return {
    key: `space:${herdr.spaceId}`, name: herdr.projectName || herdr.spaceName, color: herdr.color, herdr,
    project: Boolean(herdr.projectName),
    branch: herdr.branch?.replace(/^\d{4}-\d{2}-\d{2}-(?=.)/, ""), fullBranch: herdr.branch,
    order: herdr.spaceOrder ?? reports.find((r) => r.spaceOrder !== undefined)?.spaceOrder ?? Infinity,
    terminals, children: [],
  }
}

export function terminalSpaces(terminals) {
  const spaces = new Map()
  const other = { key: "other", name: "Other terminals", terminals: [], children: [] }
  for (const card of terminals) {
    const herdr = card.tui.herdr
    if (!herdr) {
      other.terminals.push(card)
      continue
    }
    if (!spaces.has(herdr.spaceId)) spaces.set(herdr.spaceId, [])
    spaces.get(herdr.spaceId).push(card)
  }
  const groups = [...spaces.values()].map(terminalSpace).sort((a, b) => a.order - b.order || byName.compare(a.name, b.name))
  placeIntegrationTabs(groups)
  const projects = new Map()
  for (const group of groups) {
    if (!group.terminals.length) continue
    const { projectId } = group.herdr
    const key = projectId && group.project ? `project:${projectId}` : group.key
    if (!projects.has(key)) projects.set(key, [])
    projects.get(key).push(group)
  }
  const roots = [...projects].map(([key, spaces]) => projectTree(key, spaces))
  if (other.terminals.length) roots.push(other)
  roots.forEach(countTerminals)
  return roots
}
