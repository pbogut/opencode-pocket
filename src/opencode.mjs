import { EventEmitter } from "node:events"
import { conversationMessages } from "./opencode-message.mjs"

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function queryWithDirectory(path, directory) {
  if (!directory) return path
  const url = new URL(path, "http://local.invalid")
  if (!url.searchParams.has("directory")) url.searchParams.set("directory", directory)
  return `${url.pathname}${url.search}`
}

export function eventPayload(event) {
  return event?.data && typeof event.data === "object" ? event.data : {}
}

export function requestId(value) {
  if (!value || typeof value !== "object") return ""
  return value.id || value.requestID || value.requestId || value.permissionID || value.questionID || ""
}

export function sessionId(value) {
  if (!value || typeof value !== "object") return ""
  return value.sessionID || value.sessionId || value.session?.id || ""
}

export function normalizeEvent(event) {
  const type = event?.type || "unknown"
  const data = eventPayload(event)
  const sid = sessionId(data) || sessionId(data.form)

  if (type === "form.created") return { type: "question.asked", sessionId: sid, request: data.form, requestId: data.form.id, raw: event }
  if (type === "form.replied" || type === "form.cancelled") return {
    type: type === "form.replied" ? "question.replied" : "question.rejected", sessionId: sid, requestId: data.id, raw: event,
  }
  if (type === "permission.asked") return {
    type, sessionId: sid, requestId: requestId(data),
    request: permissionRequest(data), raw: event,
  }
  if (["session.execution.started", "session.step.started", "session.retry.scheduled"].includes(type)) return {
    type: "session.status", sessionId: sid,
    status: type === "session.retry.scheduled" ? { type: "retry", attempt: data.attempt, next: data.at, message: data.error?.message } : { type: "busy" }, raw: event,
  }
  if (["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"].includes(type)) return {
    type: "session.status", sessionId: sid, status: { type: "idle" },
    failed: type !== "session.execution.succeeded", raw: event,
  }
  if (["session.renamed", "session.moved", "session.archived", "session.unarchived", "session.agent.selected", "session.model.selected", "session.usage.updated"].includes(type)) return {
    type: "session.updated", sessionId: sid, data, raw: event,
  }
  if (sid && type.startsWith("session.") && !["session.created", "session.deleted"].includes(type)) return {
    type: type === "session.step.ended" && data.files?.length ? "message.part" : "message.updated",
    sessionId: sid, part: { type: "patch", files: data.files }, raw: event,
  }

  if (type === "permission.replied") {
    return { type, sessionId: sid, requestId: requestId(data), raw: event }
  }
  return { type, sessionId: sid, data, raw: event }
}

function permissionRequest(request) {
  return { ...request, permission: request.action, patterns: request.resources, always: request.save || [] }
}

function sessionInfo(session) {
  return { ...session, directory: session.location?.directory || "" }
}

function queryWithLocation(path, directory) {
  if (!directory) return path
  const url = new URL(path, "http://local.invalid")
  url.searchParams.set("location[directory]", directory)
  return `${url.pathname}${url.search}`
}

export async function* parseSSE(body) {
  if (!body) return
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, "\n")
    while (true) {
      const boundary = buffer.indexOf("\n\n")
      if (boundary < 0) break
      const block = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n")
      if (!data) continue
      try {
        yield JSON.parse(data)
      } catch {
        // Ignore malformed/non-JSON SSE frames. OpenCode heartbeats are comments and land here only if unusual.
      }
    }
  }
}

export class OpenCodeBridge extends EventEmitter {
  constructor(config) {
    super()
    this.config = config
    this.sessions = new Map()
    this.statuses = new Map()
    this.questions = new Map()
    this.permissions = new Map()
    this.suppressedCompletions = new Set()
    this.running = false
    this.abortController = null
    this.connected = false
    this.lastError = null
    this.lastEventAt = 0
    this.sessionRefreshes = new Map()
    this.revision = 0
    this.changes = new Map()
    this.deletedSessions = new Set()
    this.endpointGeneration = 0
    this.refreshPromise = null
  }

  authHeaders() {
    if (!this.config.openCodePassword) return {}
    const token = Buffer.from(`${this.config.openCodeUsername}:${this.config.openCodePassword}`).toString("base64")
    return { Authorization: `Basic ${token}` }
  }

  setEndpoint(url, password = this.config.openCodePassword, username = this.config.openCodeUsername) {
    if (url === this.config.openCodeUrl && password === this.config.openCodePassword && username === this.config.openCodeUsername) return
    this.config = { ...this.config, openCodeUrl: url, openCodePassword: password, openCodeUsername: username }
    this.endpointGeneration++
    this.refreshPromise = null
    this.abortController?.abort()
    this.connected = false
    this.emitState()
  }

  async request(path, options = {}) {
    const url = `${this.config.openCodeUrl}${path}`
    const headers = {
      Accept: "application/json",
      ...this.authHeaders(),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    }
    const response = await fetch(url, { signal: options.signal || AbortSignal.timeout(10_000), ...options, headers })
    if (!response.ok) {
      const detail = await response.text().catch(() => "")
      throw Object.assign(new Error(`OpenCode ${options.method || "GET"} ${path} failed: ${response.status} ${detail}`.trim()), { statusCode: response.status })
    }
    if (response.status === 204) return null
    const contentType = response.headers.get("content-type") || ""
    if (contentType.includes("application/json")) return response.json()
    const text = await response.text()
    if (!text) return null
    try { return JSON.parse(text) } catch { return text }
  }

  directoryForSession(sid) {
    const session = this.sessions.get(sid)
    return session?.directory || session?.path?.cwd || this.config.openCodeDirectory || ""
  }

  async pages(path, limit = Infinity) {
    const result = []
    let cursor
    do {
      const url = new URL(path, "http://local.invalid")
      if (cursor) { url.searchParams.delete("order"); url.searchParams.set("cursor", cursor) }
      const page = await this.request(`${url.pathname}${url.search}`)
      if (!Array.isArray(page?.data)) throw new Error("OpenCode returned an invalid collection")
      result.push(...page.data)
      cursor = page.cursor?.next
    } while (cursor && result.length < limit)
    return result.slice(0, limit)
  }

  async health() {
    try {
      const data = await this.request("/api/info")
      if (!/^2\./.test(data?.version || "")) throw new Error("Pocket requires OpenCode 2.0 or newer in the 2.x series")
      return { ok: true, data }
    } catch (error) {
      return { ok: false, error: error.statusCode === 404 ? "Pocket requires OpenCode 2.0; this server does not expose the 2.0 API" : String(error.message || error) }
    }
  }

  changed(kind, id) {
    this.changes.set(`${kind}:${id}`, ++this.revision)
  }

  reconcile(map, entries, kind, revision) {
    const next = new Map(entries)
    for (const id of new Set([...map.keys(), ...next.keys()])) {
      if ((this.changes.get(`${kind}:${id}`) || 0) > revision) continue
      if (next.has(id)) map.set(id, next.get(id))
      else map.delete(id)
    }
  }

  async refresh() {
    if (this.refreshPromise) return this.refreshPromise
    const pending = this.refreshSnapshot().finally(() => { if (this.refreshPromise === pending) this.refreshPromise = null })
    this.refreshPromise = pending
    return pending
  }

  async refreshSnapshot() {
    const revision = this.revision
    const generation = this.endpointGeneration
    const directory = this.config.openCodeDirectory
    const sessionPath = queryWithDirectory("/api/session?limit=200", directory)
    const [sessions, statuses] = await Promise.all([
      this.pages(sessionPath),
      this.request("/api/session/active"),
    ])

    if (generation !== this.endpointGeneration) return
    this.reconcile(this.sessions, sessions.filter((item) => item?.id).map((item) => [item.id, sessionInfo(item)]), "session", revision)
    this.reconcile(this.statuses, Object.keys(statuses?.data || {}).map((sid) => [sid, { type: "busy" }]), "status", revision)

    await this.refreshPending()
    this.emitState()
  }

  async refreshPending() {
    const revision = this.revision
    const generation = this.endpointGeneration
    const directories = new Set([this.config.openCodeDirectory].filter(Boolean))
    for (const session of this.sessions.values()) {
      if (session?.directory) directories.add(session.directory)
    }
    if (directories.size === 0) directories.add("")

    const questions = new Map()
    const permissions = new Map()
    for (const directory of directories) {
      const q = await this.request(queryWithLocation("/api/form", directory))
      for (const item of q.data || []) {
        const id = requestId(item)
        if (id) questions.set(id, item)
      }
      const p = await this.request(queryWithLocation("/api/permission/request", directory))
      for (const raw of p.data || []) {
        const item = permissionRequest(raw)
        const id = requestId(item)
        if (id) permissions.set(id, item)
      }
    }
    if (generation !== this.endpointGeneration) return
    this.reconcile(this.questions, questions, "question", revision)
    this.reconcile(this.permissions, permissions, "permission", revision)
  }

  snapshot() {
    const sessions = [...this.sessions.values()]
      .map((session) => ({
        ...session,
        status: this.statuses.get(session.id) || { type: "idle" },
        attention: this.attentionForSession(session.id),
      }))
      .sort((a, b) => (b?.time?.updated || b?.time?.created || 0) - (a?.time?.updated || a?.time?.created || 0))

    return {
      connected: this.connected,
      lastError: this.lastError,
      lastEventAt: this.lastEventAt,
      sessions,
      questions: [...this.questions.values()],
      permissions: [...this.permissions.values()],
    }
  }

  attentionForSession(sid) {
    const question = [...this.questions.values()].find((item) => sessionId(item) === sid)
    if (question) return { type: "question", id: requestId(question) }
    const permission = [...this.permissions.values()].find((item) => sessionId(item) === sid)
    if (permission) return { type: "permission", id: requestId(permission) }
    return null
  }

  emitState() {
    this.emit("state", this.snapshot())
  }

  handleEvent(raw) {
    this.lastEventAt = Date.now()
    const event = normalizeEvent(raw)
    const previousStatus = event.sessionId ? this.statuses.get(event.sessionId) : null
    const sessionLifecycle = event.type === "session.created" || event.type === "session.updated" || event.type === "session.deleted"
    let stateChanged = false
    if (raw.type === "server.connected") void this.refresh().catch(() => {})
    if (event.sessionId && !this.sessions.has(event.sessionId) && !sessionLifecycle) {
      // Session metadata is authoritative and cheap enough to refresh when a previously unseen session appears.
      this.refreshSession(event.sessionId).catch(() => {})
    }

    if (event.type === "session.created" || event.type === "session.updated") {
      this.deletedSessions.delete(event.sessionId)
      this.changed("session", event.sessionId)
      const current = this.sessions.get(event.sessionId)
      if (current && event.data) {
        const { agent, model, title, cost, tokens, location } = event.data
        const updates = Object.fromEntries(Object.entries({ agent, model, title, cost, tokens, location }).filter(([, value]) => value !== undefined))
        if (raw.type === "session.archived" || raw.type === "session.unarchived") {
          updates.time = { ...current.time, archived: raw.type === "session.archived" ? raw.created ?? this.lastEventAt : undefined }
        }
        this.sessions.set(event.sessionId, sessionInfo({ ...current, ...updates }))
        stateChanged = true
      }
      this.refreshSession(event.sessionId).catch(() => {})
    } else if (event.type === "session.deleted" && event.sessionId) {
      this.deletedSessions.add(event.sessionId)
      this.changed("session", event.sessionId)
      this.changed("status", event.sessionId)
      this.sessions.delete(event.sessionId)
      this.statuses.delete(event.sessionId)
      this.suppressedCompletions.delete(event.sessionId)
      for (const [id, item] of this.questions) if (sessionId(item) === event.sessionId) { this.changed("question", id); this.questions.delete(id) }
      for (const [id, item] of this.permissions) if (sessionId(item) === event.sessionId) { this.changed("permission", id); this.permissions.delete(id) }
      stateChanged = true
    } else if (event.type === "question.asked" && event.requestId) {
      this.changed("question", event.requestId)
      this.questions.set(event.requestId, event.request)
      stateChanged = true
    } else if ((event.type === "question.replied" || event.type === "question.rejected") && event.requestId) {
      this.changed("question", event.requestId)
      this.questions.delete(event.requestId)
      stateChanged = true
    } else if (event.type === "permission.asked" && event.requestId) {
      this.changed("permission", event.requestId)
      this.permissions.set(event.requestId, event.request)
      stateChanged = true
    } else if (event.type === "permission.replied" && event.requestId) {
      this.changed("permission", event.requestId)
      this.permissions.delete(event.requestId)
      stateChanged = true
    } else if (event.type === "session.status" && event.sessionId) {
      this.changed("status", event.sessionId)
      if (event.failed) this.suppressedCompletions.add(event.sessionId)
      if (event.status?.type === "idle") this.statuses.delete(event.sessionId)
      else {
        if (!previousStatus && ["busy", "retry"].includes(event.status?.type)) this.suppressedCompletions.delete(event.sessionId)
        this.statuses.set(event.sessionId, event.status)
      }
      stateChanged = true
      if (event.status?.type === "idle") {
        this.changed("session", event.sessionId)
        void this.refreshSession(event.sessionId).catch(() => {})
      }
    } else if (event.type === "session.error" && event.sessionId) {
      this.suppressedCompletions.add(event.sessionId)
    }

    const completionSuppressed = this.suppressedCompletions.has(event.sessionId)
    if (event.type === "session.status" && event.status?.type === "idle") this.suppressedCompletions.delete(event.sessionId)
    if (stateChanged) this.emitState()
    this.emit("event", event)
    if (event.type === "session.status" && event.status?.type === "idle" && ["busy", "retry"].includes(previousStatus?.type) && !completionSuppressed) {
      this.emit("event", {
        type: "session.completed",
        sessionId: event.sessionId,
        previousStatus,
        completedAt: this.lastEventAt,
      })
    }
  }

  async refreshSession(sid) {
    if (!sid || this.sessionRefreshes.has(sid)) return this.sessionRefreshes.get(sid)
    const generation = this.endpointGeneration
    const pending = (async () => {
      while (!this.deletedSessions.has(sid) && generation === this.endpointGeneration) {
        const revision = this.changes.get(`session:${sid}`)
        const response = await this.request(`/api/session/${encodeURIComponent(sid)}`)
        if (generation !== this.endpointGeneration || this.deletedSessions.has(sid)) return
        if (revision !== this.changes.get(`session:${sid}`)) continue
        if (response?.data?.id) {
          this.changed("session", sid)
          this.sessions.set(sid, sessionInfo(response.data))
          this.emitState()
        }
        return
      }
    })().finally(() => this.sessionRefreshes.delete(sid))
    this.sessionRefreshes.set(sid, pending)
    return pending
  }

  async start() {
    if (this.running) return
    this.running = true
    const health = await this.health()
    if (!health.ok) {
      this.lastError = health.error
      this.emitState()
    }
    if (health.ok) await this.refresh().catch((error) => {
      this.lastError = String(error.message || error)
    })
    this.eventLoop().catch(() => {})
  }

  stop() {
    this.running = false
    this.endpointGeneration++
    this.refreshPromise = null
    this.abortController?.abort()
  }

  async eventLoop() {
    let backoff = 500
    while (this.running) {
      this.abortController = new AbortController()
      try {
        const health = await this.health()
        if (!health.ok) throw new Error(health.error)
        const path = "/api/event"
        const response = await fetch(`${this.config.openCodeUrl}${path}`, {
          headers: { Accept: "text/event-stream", ...this.authHeaders() },
          signal: this.abortController.signal,
        })
        if (!response.ok || !response.body) throw new Error(`SSE failed with ${response.status}`)
        this.connected = true
        this.lastError = null
        this.emitState()
        backoff = 500
        // Subscribe first, then reconcile events missed while disconnected.
        void this.refresh().catch(() => {})
        for await (const event of parseSSE(response.body)) {
          if (!this.running) break
          this.handleEvent(event)
        }
        if (this.running) throw new Error("OpenCode event stream ended")
      } catch (error) {
        if (!this.running) break
        this.connected = false
        this.lastError = String(error.message || error)
        this.emitState()
        await sleep(backoff)
        backoff = Math.min(backoff * 2, 10_000)
      }
    }
  }

  async readTranscript(sid, limit) {
    const count = Math.max(1, Math.min(limit, 300))
    const data = await this.pages(`/api/session/${encodeURIComponent(sid)}/message?limit=${Math.min(count, 200)}&order=desc`, count)
    return data.reverse()
  }

  async listMessages(sid, limit = 100) {
    return conversationMessages(await this.readTranscript(sid, limit), this.sessions.get(sid))
  }

  async getMessage(sid, messageId) {
    const { data } = await this.request(`/api/session/${encodeURIComponent(sid)}/message/${encodeURIComponent(messageId)}`)
    if (data?.id === messageId) return conversationMessages([data], this.sessions.get(sid))[0]
  }

  async listChangeTurns(sid) {
    const messages = await this.listMessages(sid, 300)
    const prompts = new Map()
    const turns = new Map()
    const directory = this.directoryForSession(sid).replace(/\/$/, "")

    for (const message of messages) {
      const info = message?.info || message
      if (info?.role !== "user" || !info.id) continue
      const text = (Array.isArray(message?.parts) ? message.parts : [])
        .filter((part) => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n")
      prompts.set(info.id, (text.split("\n").find((line) => line.trim())?.trim() || "User request").slice(0, 200))
    }

    for (const message of messages) {
      const info = message?.info || message
      const patchParts = (Array.isArray(message?.parts) ? message.parts : []).filter((part) => part?.type === "patch")
      if (!info?.parentID || patchParts.length === 0) continue
      const turn = turns.get(info.parentID) || {
        messageId: info.parentID,
        assistantMessageId: info.id || "",
        title: prompts.get(info.parentID) || "Changed files",
        time: info.time?.created || 0,
        files: new Set(),
      }
      for (const part of patchParts) {
        for (const file of Array.isArray(part.files) ? part.files : []) {
          turn.files.add(directory && file.startsWith(`${directory}/`) ? file.slice(directory.length + 1) : file)
        }
      }
      turns.set(info.parentID, turn)
    }

    return [...turns.values()].map((turn) => ({ ...turn, files: [...turn.files] }))
  }

  async getMessageDiff(sid, messageId) {
    const data = (await this.request(`/api/session/${encodeURIComponent(sid)}/diff?from=${encodeURIComponent(messageId)}`)).data
    return (Array.isArray(data) ? data : []).map((item) => ({
      file: item?.file || item?.path || "",
      status: item?.status || "modified",
      additions: Number(item?.additions || 0),
      deletions: Number(item?.deletions || 0),
      patch: typeof item?.patch === "string" ? item.patch : "",
    }))
  }

  async listAgents(sid) {
    const data = (await this.request(queryWithLocation("/api/agent", this.directoryForSession(sid)))).data
    return (Array.isArray(data) ? data : [])
      .filter((agent) => agent && !agent.hidden && (agent.mode === "primary" || agent.mode === "all"))
      .map((agent) => ({
        name: agent.id,
        description: agent.description || "",
        mode: agent.mode,
        color: agent.color || "",
        model: agent.model?.providerID && agent.model?.id
          ? {
              providerID: agent.model.providerID,
              modelID: agent.model.id,
              ...(agent.model.variant ? { variant: agent.model.variant } : {}),
            }
          : null,
      }))
      .filter((agent) => agent.name)
  }

  async listModels(sid) {
    const directory = this.directoryForSession(sid)
    const [models, providers] = await Promise.all([
      this.request(queryWithLocation("/api/model", directory)),
      this.request(queryWithLocation("/api/provider", directory)),
    ])
    const names = new Map((providers.data || []).map((provider) => [provider.id, provider.name]))
    const result = []
    for (const model of models.data || []) {
      if (!model?.id || !model.enabled || model.status === "deprecated") continue
      result.push({
        providerID: model.providerID,
        providerName: names.get(model.providerID) || model.providerID,
        modelID: model.id,
        name: model.name || model.id,
        status: model.status || "active",
        supportsImages: model.capabilities?.input?.includes("image") === true,
        variants: (model.variants || []).map((variant) => variant.id),
        ...(Number.isFinite(model.limit?.context) && model.limit.context > 0 ? { contextLimit: model.limit.context } : {}),
      })
    }
    return result.sort((a, b) => a.providerName.localeCompare(b.providerName) || a.name.localeCompare(b.name))
  }

  async describe() {
    const location = await this.request(queryWithLocation("/api/location", this.config.openCodeDirectory))
    return { path: { directory: location.directory }, project: location.project }
  }

  async createSession(directory = "") {
    const cwd = directory || this.config.openCodeDirectory
    const response = await this.request("/api/session", { method: "POST", body: JSON.stringify(cwd ? { location: { directory: cwd } } : {}) })
    const session = response.data && sessionInfo(response.data)
    if (!session?.id) throw new Error("OpenCode returned an invalid session")
    this.deletedSessions.delete(session.id)
    this.changed("session", session.id)
    this.sessions.set(session.id, session)
    this.emitState()
    return session
  }

  async archiveSession(sid) {
    if (!this.sessions.has(sid)) throw Object.assign(new Error("Session not found"), { statusCode: 404 })
    await this.request(`/api/session/${encodeURIComponent(sid)}`, {
      method: "PATCH", body: JSON.stringify({ archived: true }),
    })
    // The update returns 204. Check the result even if the event stream missed it.
    this.changed("session", sid)
    await this.refreshSession(sid)
    if (this.sessions.get(sid)?.time?.archived == null) {
      throw Object.assign(new Error("OpenCode did not confirm the archive. Check that your version supports archiving."), { statusCode: 409 })
    }
  }

  async sendMessage(sid, text, agent = "", images = [], model = null) {
    if (agent) await this.switchAgent(sid, agent)
    if (model) await this.request(`/api/session/${encodeURIComponent(sid)}/model`, {
      method: "POST", body: JSON.stringify({ model: { providerID: model.providerID, id: model.modelID, ...(model.variant ? { variant: model.variant } : {}) } }),
    })
    const body = {
      text,
      ...(images.length ? { files: images.map(({ filename, url }) => ({ name: filename, uri: url })) } : {}),
    }
    return this.request(`/api/session/${encodeURIComponent(sid)}/prompt`, {
      method: "POST",
      body: JSON.stringify(body),
    })
  }

  async switchAgent(sid, agent) {
    return this.request(`/api/session/${encodeURIComponent(sid)}/agent`, {
      method: "POST",
      body: JSON.stringify({ agent }),
    })
  }

  async abortSession(sid) {
    this.suppressedCompletions.add(sid)
    try {
      return await this.request(`/api/session/${encodeURIComponent(sid)}/interrupt?resume=false`, {
        method: "POST",
      })
    } catch (error) {
      this.suppressedCompletions.delete(sid)
      throw error
    }
  }

  async replyQuestion(id, answer) {
    const question = this.questions.get(id)
    const sid = sessionId(question)
    const path = `/api/session/${encodeURIComponent(sid)}/form/${encodeURIComponent(id)}/reply`
    const result = await this.request(path, { method: "POST", body: JSON.stringify({ answer }) })
    this.changed("question", id)
    this.questions.delete(id)
    this.emitState()
    return result
  }

  async rejectQuestion(id) {
    const question = this.questions.get(id)
    const sid = sessionId(question)
    const path = `/api/session/${encodeURIComponent(sid)}/form/${encodeURIComponent(id)}`
    const result = await this.request(path, { method: "DELETE" })
    this.changed("question", id)
    this.questions.delete(id)
    this.emitState()
    return result
  }

  async replyPermission(sid, id, response) {
    if (!["once", "always", "reject"].includes(response)) throw new Error("Invalid permission response")
    const result = await this.request(
      `/api/session/${encodeURIComponent(sid)}/permission/${encodeURIComponent(id)}/reply`,
      { method: "POST", body: JSON.stringify({ decision: response }) },
    )
    this.changed("permission", id)
    this.permissions.delete(id)
    this.emitState()
    return result
  }
}
