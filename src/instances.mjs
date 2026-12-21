import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import { isDeepStrictEqual } from "node:util"
import { OpenCodeDiscovery } from "./discovery.mjs"
import { OpenCodeBridge } from "./opencode.mjs"
import { isListedSession, terminalRootId } from "../public/terminal-state.js"

const SERVICE_OFFLINE_TIMEOUT_MS = 30_000

export function instanceIdForUrl(url) {
  return createHash("sha256").update(url).digest("hex").slice(0, 12)
}

function serverAddress(url) {
  const endpoint = URL.parse(url)
  return endpoint && ["http:", "https:"].includes(endpoint.protocol) ? endpoint.host : ""
}

export function activeSessionId(sessions, tui) {
  if (tui?.connected) return terminalRootId(tui, sessions)
  const topLevel = (Array.isArray(sessions) ? sessions : [])
    .filter((session) => session?.id && isListedSession(session))
    .sort((a, b) => (b?.time?.updated || b?.time?.created || 0) - (a?.time?.updated || a?.time?.created || 0))
  return topLevel[0]?.id || ""
}

function pluginServerUrl(value) {
  let target
  try { target = new URL(value) } catch { return "" }
  const host = target.hostname.replace(/^\[|\]$/g, "")
  if (!["127.0.0.1", "localhost", "::1"].includes(host) || target.protocol !== "http:" || !target.port) return ""
  return target.origin
}

function invalidPluginReport(field) {
  const error = new Error(`Invalid plugin state report: ${field}`)
  error.statusCode = 400
  return error
}

function herdrMetadata(value, previous) {
  if (!value) return
  const herdr = {}
  for (const key of ["spaceId", "spaceName", "tabName", "projectName", "branch", "childName", "parentSpaceId"]) {
    const field = value[key]
    if (typeof field === "string" && field.trim() && field.length <= 256) herdr[key] = field.trim()
  }
  if (!herdr.spaceId || !herdr.spaceName || !herdr.tabName) return
  if (typeof value.projectId === "string" && /^[a-f0-9]{64}$/.test(value.projectId)) herdr.projectId = value.projectId
  if (typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)) herdr.color = value.color
  for (const key of ["spaceOrder", "tabOrder"]) {
    if (Number.isSafeInteger(value[key]) && value[key] >= 0) herdr[key] = value[key]
  }
  if (previous?.spaceId === herdr.spaceId && previous.tabName === herdr.tabName && previous.tabOrder !== undefined) {
    herdr.tabOrder ??= previous.tabOrder
  }
  return herdr
}

function primarySource(sources) {
  return ["configured", "service", "plugin", "discovered"].find((source) => sources.has(source)) || "discovered"
}

export class InstanceManager extends EventEmitter {
  constructor(config, options = {}) {
    super()
    this.config = config
    this.Bridge = options.Bridge || OpenCodeBridge
    this.discovery = options.discovery || new OpenCodeDiscovery({ file: config.openCodeServiceFile })
    this.instances = new Map()
    this.reportSequences = new Map()
    this.herdrSpaceOrder = new Map()
    this.maintenanceTimer = null
    this.discovery.on("up", (endpoint) => {
      this.add(endpoint.url, { source: "service", password: endpoint.password }).catch((error) => this.emit("error", error))
    })
    this.discovery.on("down", (endpoint) => {
      const instance = this.instanceForUrl(endpoint.url)
      if (instance) this.removeSource(instance, "service")
    })
    this.discovery.on("error", (error) => this.emit("error", error))
  }

  async start() {
    if (this.config.openCodeUrl) await this.add(this.config.openCodeUrl, { source: "configured" })
    if (this.config.discovery) this.discovery.start()
    this.maintenanceTimer = setInterval(() => {
      const now = Date.now()
      this.expireTuiStates(now)
      this.expireOfflineSources(now)
    }, 3_000)
    this.maintenanceTimer.unref?.()
  }

  async add(url, metadata = {}) {
    const normalizedUrl = url.replace(/\/$/, "")
    const id = metadata.id || instanceIdForUrl(normalizedUrl)
    const source = metadata.source || "discovered"
    const existing = this.instances.get(id) || this.instanceForUrl(normalizedUrl)
    if (existing) {
      const previousSource = existing.source
      const previousServiceName = existing.serviceName
      const addedSource = !existing.sources.has(source)
      existing.sources.add(source)
      existing.source = primarySource(existing.sources)
      if (metadata.serviceName) existing.serviceName = metadata.serviceName
      if (metadata.password !== undefined) {
        existing.directEndpoint = { url: normalizedUrl, password: metadata.password, username: "opencode" }
        if (![...existing.terminals.values()].some((terminal) => terminal.connected)) existing.bridge.setEndpoint?.(normalizedUrl, metadata.password, "opencode")
      }
      if (source === "service" && addedSource) existing.offlineSince = null
      if (existing.source !== previousSource || existing.serviceName !== previousServiceName) this.emitState()
      return existing
    }

    const bridge = new this.Bridge({
      ...this.config,
      openCodeUrl: metadata.relayUrl || normalizedUrl,
      ...(metadata.relayUrl ? { openCodeUsername: "opencode", openCodePassword: this.config.pluginToken } : {}),
      ...(metadata.password !== undefined ? { openCodeUsername: "opencode", openCodePassword: metadata.password } : {}),
      openCodeDirectory: metadata.directory || this.config.openCodeDirectory,
    })
    const instance = {
      id,
      url: normalizedUrl,
      // The bridge endpoint can be a private relay. Only identify the original server.
      address: serverAddress(normalizedUrl),
      source,
      sources: new Set([source]),
      serviceName: metadata.serviceName || "",
      path: null,
      project: null,
      bridge,
      tui: null,
      terminals: new Map(),
      directEndpoint: metadata.relayUrl ? null : { url: normalizedUrl, password: metadata.password ?? this.config.openCodePassword, username: metadata.password !== undefined ? "opencode" : this.config.openCodeUsername },
      offlineSince: null,
    }
    this.instances.set(id, instance)
    bridge.on("state", () => this.emitState())
    bridge.on("event", (event) => this.emit("event", { ...event, instanceId: id }))
    await bridge.start()
    const description = await bridge.describe().catch(() => null)
    if (description) {
      instance.path = description.path
      instance.project = description.project
    }
    this.emitState()
    return instance
  }

  remove(id) {
    const instance = this.instances.get(id)
    if (!instance) return false
    instance.bridge.stop()
    this.instances.delete(id)
    this.emitState()
    return true
  }

  removeSource(instance, source) {
    if (!instance.sources.delete(source)) return false
    if (instance.sources.size === 0) return this.remove(instance.id)
    if (source === "service") instance.serviceName = ""
    instance.source = primarySource(instance.sources)
    this.emitState()
    return true
  }

  get(id) {
    return this.instances.get(id)
  }

  bridge(id) {
    const instance = this.get(id)
    if (!instance) throw new Error(`OpenCode instance not found: ${id}`)
    return instance.bridge
  }

  async refresh() {
    await Promise.all([...this.instances.values()].map((instance) => instance.bridge.refresh().catch(() => {})))
    this.emitState()
  }

  health() {
    return Promise.all([...this.instances.values()].map(async (instance) => ({
      instanceId: instance.id,
      ...(await instance.bridge.health()),
    })))
  }

  instanceForUrl(value) {
    if (typeof value !== "string") return null
    const normalizedUrl = value.replace(/\/$/, "")
    const localUrl = pluginServerUrl(normalizedUrl)
    return [...this.instances.values()].find((instance) => {
      if (instance.url === normalizedUrl) return true
      const instanceLocalUrl = pluginServerUrl(instance.url)
      return localUrl && instanceLocalUrl && new URL(localUrl).port === new URL(instanceLocalUrl).port
    }) || null
  }

  instanceForPluginUrl(value) {
    const serverUrl = pluginServerUrl(value)
    return serverUrl ? this.instanceForUrl(serverUrl) : null
  }

  async updateTuiState(report) {
    if (!report || typeof report !== "object") throw invalidPluginReport("body")
    const serverUrl = pluginServerUrl(report?.serverUrl)
    const relayUrl = report.relayUrl ? pluginServerUrl(report.relayUrl) : ""
    const route = typeof report.route === "string" ? report.route : "unknown"
    const sessionId = route === "session" && typeof report.sessionId === "string" ? report.sessionId : ""
    const instanceNonce = typeof report.instanceNonce === "string" ? report.instanceNonce : ""
    const sequence = Number(report.sequence)
    if (!serverUrl) throw invalidPluginReport("serverUrl")
    if (report.relayUrl && !relayUrl) throw invalidPluginReport("relayUrl")
    if (!instanceNonce) throw invalidPluginReport("instanceNonce")
    if (!Number.isSafeInteger(sequence) || sequence < 1) throw invalidPluginReport("sequence")
    if (sequence <= (this.reportSequences.get(instanceNonce) || 0)) return this.instanceForPluginUrl(serverUrl)
    this.reportSequences.set(instanceNonce, sequence)
    for (const owner of [...this.instances.values()]) {
      if (this.instanceForPluginUrl(serverUrl) === owner || !owner.terminals.get(instanceNonce)?.connected) continue
      this.removeTuiState({ serverUrl: owner.url, instanceNonce })
    }
    const instance = await this.add(serverUrl, { source: "plugin", relayUrl })
    const previous = instance.terminals.get(instanceNonce)
    if (previous?.instanceNonce === instanceNonce && sequence <= previous.sequence) return instance
    const directory = typeof report.directory === "string" ? report.directory : ""
    const terminalLabel = typeof report.terminalLabel === "string" ? report.terminalLabel.trim().slice(0, 256) : ""
    const herdr = herdrMetadata(report.herdr, previous?.herdr)
    // Each TUI caches the layout between lookups. A heartbeat or a closed
    // window must not undo a move observed by another tab in the same space.
    if (herdr?.spaceOrder !== undefined && (previous?.herdr?.spaceId !== herdr.spaceId || previous.herdr.spaceOrder !== herdr.spaceOrder)) {
      this.herdrSpaceOrder.set(herdr.spaceId, herdr.spaceOrder)
    }
    const routeChanged = !previous?.connected || previous.route !== route || previous.sessionId !== sessionId
    const changed = routeChanged
      || previous.relayUrl !== relayUrl || previous.directory !== directory || previous.terminalLabel !== terminalLabel
      || !isDeepStrictEqual(previous.herdr, herdr)
    const terminal = {
      connected: true,
      route,
      sessionId,
      instanceNonce,
      sequence,
      routeSequence: routeChanged ? sequence : previous.routeSequence,
      pluginVersion: typeof report.pluginVersion === "string" ? report.pluginVersion : "",
      lastSeenAt: Date.now(),
      directory,
      terminalLabel,
      herdr,
      relayUrl,
    }
    instance.terminals.set(instanceNonce, terminal)
    this.updateTerminalConnection(instance)
    if (sessionId && !instance.bridge.snapshot().sessions.some((session) => session.id === sessionId)) instance.bridge.refresh().catch(() => {})
    if (changed) {
      this.emit("tui", { instanceId: instance.id, terminalId: instanceNonce, tui: this.publicTerminal(terminal) })
      this.emitState()
    }
    return instance
  }

  removeTuiState(report) {
    const instance = this.instanceForPluginUrl(report?.serverUrl)
    const terminal = instance?.terminals.get(report.instanceNonce)
    if (!terminal || report.sequence && report.sequence <= terminal.sequence) return false
    if (report.sequence) this.reportSequences.set(report.instanceNonce, Math.max(this.reportSequences.get(report.instanceNonce) || 0, report.sequence))
    terminal.connected = false
    terminal.lastSeenAt = Date.now()
    this.updateTerminalConnection(instance)
    this.emit("tui", { instanceId: instance.id, terminalId: report.instanceNonce, tui: this.publicTerminal(terminal) })
    if ([...instance.terminals.values()].some((item) => item.connected) || !this.removeSource(instance, "plugin")) this.emitState()
    return true
  }

  expireTuiStates(now = Date.now()) {
    for (const instance of [...this.instances.values()]) {
      for (const terminal of instance.terminals.values()) {
        if (!terminal.connected || now - terminal.lastSeenAt <= 12_000) continue
        this.removeTuiState({ serverUrl: instance.url, instanceNonce: terminal.instanceNonce })
      }
    }
  }

  publicTerminal(terminal) {
    if (!terminal) return null
    const { relayUrl, ...publicState } = terminal
    if (terminal.herdr && this.herdrSpaceOrder.has(terminal.herdr.spaceId)) {
      publicState.herdr = { ...terminal.herdr, spaceOrder: this.herdrSpaceOrder.get(terminal.herdr.spaceId) }
    }
    return publicState
  }

  updateTerminalConnection(instance) {
    const live = [...instance.terminals.values()].filter((item) => item.connected)
    instance.tui = live[0] || [...instance.terminals.values()].at(-1) || null
    const current = live.find((item) => item.relayUrl === instance.bridge.config.openCodeUrl)
    const relay = current || live.find((item) => item.relayUrl)
    if (relay?.relayUrl) instance.bridge.setEndpoint?.(relay.relayUrl, this.config.pluginToken, "opencode")
    else if (instance.directEndpoint) instance.bridge.setEndpoint?.(instance.directEndpoint.url, instance.directEndpoint.password, instance.directEndpoint.username)
  }

  sessionTerminal(id, terminalId, { sessionId, directory }) {
    if (!terminalId) throw Object.assign(new Error("A terminal ID is required"), { statusCode: 400 })
    const terminal = this.get(id)?.terminals.get(terminalId)
    if (!terminal?.connected || !terminal.relayUrl || terminal.route !== "session" || !terminal.sessionId) {
      throw Object.assign(new Error("The selected terminal is no longer in a session"), { statusCode: 409 })
    }
    const sessions = this.bridge(id).snapshot().sessions
    const directoryOf = (sid) => sessions.find((session) => session.id === sid)?.directory
    const current = terminal.directory || directoryOf(terminal.sessionId)
    const target = sessionId ? directoryOf(sessionId) : directory || current
    if (!current || current !== target) {
      throw Object.assign(new Error("Choose a session in the terminal's directory"), { statusCode: 409 })
    }
    return { terminal, directory: current }
  }

  async createSession(id, directory, terminalId) {
    const target = terminalId ? this.sessionTerminal(id, terminalId, { directory }) : null
    const session = await this.bridge(id).createSession(target?.directory ?? directory)
    if (terminalId) await this.selectSession(id, session.id, terminalId)
    return session
  }

  async selectSession(id, sid, terminalId) {
    const { terminal } = this.sessionTerminal(id, terminalId, { sessionId: sid })
    const response = await fetch(`${terminal.relayUrl}/pocket/select`, {
      method: "POST",
      headers: { Authorization: `Basic ${Buffer.from(`opencode:${this.config.pluginToken}`).toString("base64")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: sid }), signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) throw new Error("The terminal could not select this session")
  }

  expireOfflineSources(now = Date.now()) {
    for (const instance of [...this.instances.values()]) {
      if (instance.bridge.snapshot().connected) {
        instance.offlineSince = null
        continue
      }
      if (instance.offlineSince == null) instance.offlineSince = now
      if (!instance.sources.has("service") || now - instance.offlineSince <= SERVICE_OFFLINE_TIMEOUT_MS) continue
      this.removeSource(instance, "service")
    }
  }

  snapshot() {
    const instances = []
    const sessions = []
    const questions = []
    const permissions = []

    for (const instance of this.instances.values()) {
      const snapshot = instance.bridge.snapshot()
      instances.push({
        id: instance.id,
        address: instance.address,
        source: instance.source,
        serviceName: instance.serviceName,
        connected: snapshot.connected,
        lastError: snapshot.lastError,
        lastEventAt: snapshot.lastEventAt,
        path: instance.path,
        project: instance.project,
        tui: this.publicTerminal(instance.tui),
        terminals: [...instance.terminals.values()].map((terminal) => this.publicTerminal(terminal)),
        activeSessionId: activeSessionId(snapshot.sessions, instance.tui),
        sessionCount: snapshot.sessions.filter(isListedSession).length,
      })
      sessions.push(...snapshot.sessions.map((session) => ({ ...session, instanceId: instance.id })))
      questions.push(...snapshot.questions.map((question) => ({ ...question, instanceId: instance.id })))
      permissions.push(...snapshot.permissions.map((permission) => ({ ...permission, instanceId: instance.id })))
    }

    sessions.sort((a, b) => (b?.time?.updated || b?.time?.created || 0) - (a?.time?.updated || a?.time?.created || 0))
    return {
      connected: instances.some((instance) => instance.connected),
      instances,
      sessions,
      questions,
      permissions,
    }
  }

  emitState() {
    this.emit("state", this.snapshot())
  }

  stop() {
    clearInterval(this.maintenanceTimer)
    this.maintenanceTimer = null
    this.discovery.stop()
    for (const instance of this.instances.values()) instance.bridge.stop()
    this.instances.clear()
    this.herdrSpaceOrder.clear()
  }
}
