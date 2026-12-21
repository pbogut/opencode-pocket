import { randomUUID, timingSafeEqual } from "node:crypto"
import http from "node:http"
import { watch } from "node:fs"
import { readFile, stat } from "node:fs/promises"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { loadConfig } from "./config.mjs"
import { HexDictation } from "./hex.mjs"
import { InstanceManager } from "./instances.mjs"
import { loadPluginToken } from "./plugin-token.mjs"
import { Notifications } from "./notifications.mjs"
import { MAX_MESSAGE_BODY_BYTES, validateImageModelSupport, validateMessageInput } from "./message-input.mjs"
import { publicAssets } from "./public-assets.mjs"
import { StateClient, indexState, sseEvent } from "./sse-client.mjs"
import { MessageStream } from "./message-stream.mjs"
import { readMarkdownImage } from "./markdown-image.mjs"

const config = loadConfig()
const dictation = new HexDictation()
const pluginToken = await loadPluginToken(config)
const manager = new InstanceManager({ ...config, pluginToken })
const notifications = new Notifications(config)
await notifications.start()
const publicDir = fileURLToPath(new URL("../public/", import.meta.url))
const standalone = publicAssets.get("index.html").startsWith("/$bunfs/")
const sseClients = new Map()
const messageStreams = new Map()
const devMode = process.argv.includes("--dev")
const devServerId = `${process.pid}-${Date.now()}`
const SHUTDOWN_GRACE_MS = 3_000
let publicWatcher = null
let reloadTimer = null
let shuttingDown = false
let forceShutdownTimer = null

function json(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  })
  res.end(body)
}

async function readBody(req, maxBytes) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw Object.assign(new Error("Request body too large"), { statusCode: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function bodyJson(req, maxBytes = 1_000_000) {
  const body = await readBody(req, maxBytes)
  if (!body.length) return {}
  try {
    return JSON.parse(body.toString("utf8"))
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON"), { statusCode: 400 })
  }
}

function openStream(req, res, incremental) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  })
  const client = new StateClient(res, () => {
    clearInterval(timer)
    sseClients.delete(client.id)
    client.unwatch()
  })
  client.id = randomUUID()
  client.incremental = incremental
  sseClients.set(client.id, client)
  const timer = setInterval(() => { if (!client.blocked) client.write(": heartbeat\n\n") }, 15_000)
  req.on("close", () => client.detach())
  return client
}

function broadcast(type, payload, legacyOnly = false) {
  let frame
  for (const client of sseClients.values()) {
    if (legacyOnly && client.incremental) continue
    client.write(frame ??= sseEvent(type, payload))
  }
}

function browserAgentEvent(event) {
  const { raw, ...payload } = event
  if (event.type === "message.part") {
    return { ...payload, part: event.part?.type ? { type: event.part.type } : undefined }
  }
  if (event.type === "message.updated") {
    const info = event.message?.info
    if (!info) return payload
    return {
      ...payload,
      message: {
        info: {
          id: info.id,
          role: info.role,
          agent: info.agent,
          mode: info.mode,
          model: info.model,
          variant: info.variant,
          providerID: info.providerID,
          modelID: info.modelID,
          time: info.time,
        },
      },
    }
  }
  return payload
}

function authorizedPlugin(req) {
  const value = req.headers.authorization || ""
  const token = value.startsWith("Bearer ") ? value.slice(7) : ""
  const expected = Buffer.from(pluginToken)
  const actual = Buffer.from(token)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

if (devMode) {
  publicWatcher = watch(publicDir, { recursive: true }, () => {
    clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => broadcast("dev-reload", { at: Date.now() }), 100)
  })
  publicWatcher.on("error", (error) => console.error("Live reload watcher failed", error))
}

manager.on("state", (state) => {
  for (const stream of messageStreams.values()) {
    const bridge = manager.get(stream.instanceId)?.bridge
    // Keep the subscription until the browser sees the removal or the
    // instance returns. A blocked socket may coalesce removal and re-add.
    if (!bridge) continue
    if (bridge !== stream.bridge || (!stream.connected && bridge.connected)) {
      stream.bridge = bridge
      stream.reconnect()
    }
    stream.connected = bridge.connected
  }
  if (!sseClients.size) return
  const next = indexState(state)
  for (const client of sseClients.values()) client.sendState(next)
})
manager.on("event", (event) => {
  if (event.type === "server.connected") {
    // The local relay can stay connected while its upstream reconnects.
    for (const stream of messageStreams.values()) {
      if (stream.instanceId === event.instanceId) stream.reconnect()
    }
  } else if (event.raw?.type && event.sessionId) {
    messageStreams.get(JSON.stringify([event.instanceId, event.sessionId]))?.handleEvent(event.raw)
  }
  broadcast("agent-event", browserAgentEvent(event), event.type === "message.updated")
  const snapshot = event.type === "session.completed" ? manager.snapshot() : undefined
  notifications.handleEvent(event, snapshot).catch((error) => console.error("Notification handling failed", error))
})
manager.on("tui", (event) => broadcast("tui-state", event, true))
manager.on("error", (error) => console.error("OpenCode discovery failed", error))

function mime(path) {
  return {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
  }[extname(path)] || "application/octet-stream"
}

async function serveStatic(req, res, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.slice(1)
  const safe = normalize(relative).replace(/^(\.\.(\/|\\|$))+/, "")
  let file = publicAssets.get(safe) ?? (standalone ? undefined : join(publicDir, safe))
  if (!file) return false
  try {
    const info = await stat(file)
    if (info.isDirectory()) {
      file = join(file, "index.html")
      await stat(file)
    }
    const body = await readFile(file)
    res.writeHead(200, {
      "Content-Type": mime(file),
      "Content-Length": body.byteLength,
      "Cache-Control": devMode ? "no-store" : safe === "index.html" ? "no-cache" : "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    })
    res.end(body)
    return true
  } catch {
    return false
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`)
  const path = url.pathname

  try {
    if (req.method === "GET" && path === "/api/health") {
      return json(res, 200, { hub: { ok: true }, opencode: await manager.health(), state: manager.snapshot() })
    }
    if (req.method === "GET" && path === "/api/state") {
      return json(res, 200, manager.snapshot())
    }
    if (req.method === "GET" && path === "/api/dictation") {
      return json(res, 200, { available: await dictation.available() })
    }
    const speech = path.match(/^\/api\/dictation\/(start|audio|heartbeat|finish|cancel)$/)
    if (req.method === "POST" && speech) {
      const key = req.headers["x-pocket-dictation"]
      const action = speech[1]
      if (!key || req.headers["sec-fetch-site"] === "cross-site") return json(res, 403, { error: "Forbidden" })
      if (action === "start") return json(res, 200, { id: await dictation.start() })
      if (action === "cancel") {
        await dictation.cancel(key)
        return json(res, 200, { ok: true })
      }
      let audio
      if (action === "audio") {
        if (req.headers["content-type"] !== "application/octet-stream") return json(res, 415, { error: "Expected PCM audio" })
        audio = await readBody(req, 256 * 1024)
        if (!audio.length || audio.length % 2) return json(res, 400, { error: "Invalid PCM audio" })
      }
      const result = await dictation.send(key, action, audio)
      return result ? json(res, 200, result) : json(res, 409, { error: "Dictation interrupted" })
    }
    if (req.method === "POST" && path === "/api/refresh") {
      await manager.refresh()
      return json(res, 200, manager.snapshot())
    }
    if (req.method === "GET" && path === "/api/notifications") {
      return json(res, 200, notifications.publicConfig())
    }
    if (req.method === "PUT" && path === "/api/notifications/subscription") {
      const input = await bodyJson(req)
      const subscription = await notifications.upsert(input.subscription, input.preferences)
      return json(res, 200, { preferences: subscription.preferences })
    }
    if (req.method === "DELETE" && path === "/api/notifications/subscription") {
      const input = await bodyJson(req)
      await notifications.remove(input.endpoint)
      return json(res, 200, { ok: true })
    }
    if (req.method === "PUT" && path === "/api/notifications/ntfy") {
      const input = await bodyJson(req)
      return json(res, 200, await notifications.updateNtfy(input))
    }
    if (req.method === "PUT" && path === "/api/notifications/completed") {
      const input = await bodyJson(req)
      const acknowledgedAt = Date.now()
      return json(res, 200, {
        cleared: await notifications.acknowledgeCompletion(input?.instanceId, input?.sessionId),
        acknowledgedAt,
      })
    }
    if ((req.method === "POST" || req.method === "DELETE") && path === "/api/plugin/tui-state") {
      if (!authorizedPlugin(req)) return json(res, 401, { error: "Unauthorized" })
      const input = await bodyJson(req)
      if (req.method === "DELETE") manager.removeTuiState(input)
      else await manager.updateTuiState(input)
      return json(res, 200, { ok: true })
    }
    if (req.method === "GET" && path === "/api/events") {
      const client = openStream(req, res, url.searchParams.get("incremental") === "1")
      client.sendState(indexState(manager.snapshot()))
      if (devMode) client.write(sseEvent("dev-server", { id: devServerId }))
      return
    }

    let match = path.match(/^\/api\/events\/([^/]+)\/conversation$/)
    if (match && req.method === "PUT") {
      const { generation, instanceId, sessionId } = await bodyJson(req) || {}
      const client = sseClients.get(match[1])
      if (!client?.incremental) return json(res, 404, { error: "Stream closed" })
      if (!Number.isSafeInteger(generation) || generation < 1 || typeof instanceId !== "string"
        || typeof sessionId !== "string" || Boolean(instanceId) !== Boolean(sessionId)) {
        return json(res, 400, { error: "Invalid conversation subscription" })
      }
      if (generation <= client.subscription.generation) return json(res, 200, { ok: true })
      let stream = null
      if (sessionId) {
        const key = JSON.stringify([instanceId, sessionId])
        stream = messageStreams.get(key)
        if (!stream) {
          const bridge = manager.get(instanceId)?.bridge
          if (!bridge) return json(res, 409, { error: "Instance disconnected" })
          stream = new MessageStream(bridge, sessionId, instanceId, () => messageStreams.delete(key))
          messageStreams.set(key, stream)
        }
      }
      client.watch(generation, stream)
      return json(res, 200, { ok: true })
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions$/)
    if (match && req.method === "POST") {
      const input = await bodyJson(req)
      const directory = typeof input.directory === "string" ? input.directory.trim() : ""
      const session = await manager.createSession(decodeURIComponent(match[1]), directory, typeof input.terminalId === "string" ? input.terminalId : "")
      return json(res, 201, session)
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions\/([^/]+)\/messages$/)
    if (match && req.method === "GET") {
      const bridge = manager.bridge(decodeURIComponent(match[1]))
      const sid = decodeURIComponent(match[2])
      return json(res, 200, await bridge.listMessages(sid, Number(url.searchParams.get("limit") || 100)))
    }
    if (match && req.method === "POST") {
      const instanceId = decodeURIComponent(match[1])
      const bridge = manager.bridge(instanceId)
      const sid = decodeURIComponent(match[2])
      const input = validateMessageInput(await bodyJson(req, MAX_MESSAGE_BODY_BYTES))
      if (input.model && input.images.length > 0) validateImageModelSupport(input, await bridge.listModels(sid))
      await bridge.sendMessage(sid, input.text, input.agent, input.images, input.model)
      messageStreams.get(JSON.stringify([instanceId, sid]))?.scheduleRefresh()
      return json(res, 202, { ok: true })
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions\/([^/]+)\/images\/([^/]+)\/([a-z0-9]{1,7})$/)
    if (match && req.method === "GET") {
      const [, iid, sid, partId, key] = match.map(decodeURIComponent)
      const stream = messageStreams.get(JSON.stringify([iid, sid]))
      const image = await readMarkdownImage(manager.get(iid), sid, partId, key, stream?.messages).catch(() => null)
      if (!image) return json(res, 404, { error: "Image unavailable" })
      res.writeHead(200, {
        "Content-Type": image.mime,
        "Content-Length": image.bytes.length,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      })
      return res.end(image.bytes)
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions\/([^/]+)\/changes$/)
    if (match && req.method === "GET") {
      return json(res, 200, await manager.bridge(decodeURIComponent(match[1])).listChangeTurns(decodeURIComponent(match[2])))
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions\/([^/]+)\/diff$/)
    if (match && req.method === "GET") {
      const messageId = String(url.searchParams.get("messageId") || "").trim()
      if (!messageId) return json(res, 400, { error: "messageId is required" })
      return json(res, 200, await manager.bridge(decodeURIComponent(match[1])).getMessageDiff(decodeURIComponent(match[2]), messageId))
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions\/([^/]+)\/agents$/)
    if (match && req.method === "GET") {
      return json(res, 200, await manager.bridge(decodeURIComponent(match[1])).listAgents(decodeURIComponent(match[2])))
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions\/([^/]+)\/models$/)
    if (match && req.method === "GET") {
      return json(res, 200, await manager.bridge(decodeURIComponent(match[1])).listModels(decodeURIComponent(match[2])))
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions\/([^/]+)\/agent$/)
    if (match && req.method === "POST") {
      const input = await bodyJson(req)
      const agent = String(input.agent || "").trim()
      if (!agent) return json(res, 400, { error: "Agent is required" })
      await manager.bridge(decodeURIComponent(match[1])).switchAgent(decodeURIComponent(match[2]), agent)
      return json(res, 200, { ok: true })
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions\/([^/]+)\/archive$/)
    if (match && req.method === "POST") {
      await manager.bridge(decodeURIComponent(match[1])).archiveSession(decodeURIComponent(match[2]))
      return json(res, 200, { ok: true })
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions\/([^/]+)\/abort$/)
    if (match && req.method === "POST") {
      await manager.bridge(decodeURIComponent(match[1])).abortSession(decodeURIComponent(match[2]))
      return json(res, 200, { ok: true })
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/sessions\/([^/]+)\/select$/)
    if (match && req.method === "POST") {
      const input = await bodyJson(req)
      await manager.selectSession(decodeURIComponent(match[1]), decodeURIComponent(match[2]), typeof input.terminalId === "string" ? input.terminalId : "")
      return json(res, 200, { ok: true })
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/questions\/([^/]+)\/reply$/)
    if (match && req.method === "POST") {
      const input = await bodyJson(req)
      if (!input.answer || typeof input.answer !== "object" || Array.isArray(input.answer)) return json(res, 400, { error: "answer must be an object" })
      await manager.bridge(decodeURIComponent(match[1])).replyQuestion(decodeURIComponent(match[2]), input.answer)
      return json(res, 200, { ok: true })
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/questions\/([^/]+)\/reject$/)
    if (match && req.method === "POST") {
      await manager.bridge(decodeURIComponent(match[1])).rejectQuestion(decodeURIComponent(match[2]))
      return json(res, 200, { ok: true })
    }

    match = path.match(/^\/api\/instances\/([^/]+)\/permissions\/([^/]+)\/([^/]+)\/reply$/)
    if (match && req.method === "POST") {
      const input = await bodyJson(req)
      await manager.bridge(decodeURIComponent(match[1])).replyPermission(decodeURIComponent(match[2]), decodeURIComponent(match[3]), input.response)
      return json(res, 200, { ok: true })
    }

    if (path.startsWith("/api/")) return json(res, 404, { error: "Not found" })
    if (await serveStatic(req, res, path)) return
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
    res.end("Not found")
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500
    if (status >= 500) console.error(error)
    json(res, status, { error: String(error.message || error) })
  }
})

await manager.start()
server.listen(config.port, config.host, () => {
  console.log(`OpenCode Pocket: http://${config.host}:${config.port}`)
  if (config.openCodeUrl) console.log(`OpenCode server: ${config.openCodeUrl}`)
  if (config.discovery) console.log("OpenCode discovery: local 2.0 service registration")
  console.log(`OpenCode plugin token: ${config.pluginToken ? "environment" : config.pluginTokenFile}`)
  if (devMode) console.log("Live reload: enabled")
  if (!config.openCodePassword) console.log("OpenCode auth: none configured in Pocket")
})

function forceShutdown() {
  clearTimeout(forceShutdownTimer)
  for (const client of sseClients.values()) client.destroy()
  sseClients.clear()
  server.closeAllConnections?.()
  process.exit(0)
}

function shutdown() {
  if (shuttingDown) return forceShutdown()
  shuttingDown = true
  const cancelled = dictation.close()
  manager.stop()
  clearTimeout(reloadTimer)
  publicWatcher?.close()
  for (const client of sseClients.values()) client.end()
  sseClients.clear()
  server.close(async (error) => {
    await cancelled
    clearTimeout(forceShutdownTimer)
    process.exit(error ? 1 : 0)
  })
  server.closeIdleConnections?.()
  forceShutdownTimer = setTimeout(forceShutdown, SHUTDOWN_GRACE_MS)
  forceShutdownTimer.unref()
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, shutdown)
}
