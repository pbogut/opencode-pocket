import http from "node:http"
import { timingSafeEqual } from "node:crypto"
import { SSEClient } from "./sse-client.js"

export async function relayRequest(context, method, url, body, signal) {
  const client = context.client
  const query = Object.fromEntries(url.searchParams)
  const directory = query["location[directory]"]
  const location = directory ? { directory } : context.location || context.data.location.default()
  const options = { signal }
  const path = url.pathname
  if (method === "GET") {
    if (path === "/api/info") return client.server.info(options)
    if (path === "/api/location") return client.location.get({ location }, options)
    if (path === "/api/session") return client.session.list({ ...query, ...(query.limit ? { limit: Number(query.limit) } : {}) }, options)
    if (path === "/api/session/active") return { data: await client.session.active(options) }
    if (path === "/api/agent") return client.agent.list({ location }, options)
    if (path === "/api/model") return client.model.list({ location }, options)
    if (path === "/api/provider") return client.provider.list({ location }, options)
    if (path === "/api/form") return client.form.list({ location }, options)
    if (path === "/api/permission/request") return client.permission.request.list({ location }, options)
  }
  if (path === "/api/session" && method === "POST") return { data: await client.session.create(body, options) }
  const match = path.match(/^\/api\/session\/([^/]+)(?:\/(.*))?$/)
  if (match) {
    const sessionID = decodeURIComponent(match[1])
    const action = match[2] || ""
    if (method === "PATCH" && !action && body.archived === true) {
      return client.session.update({ sessionID, archived: true }, options)
    }
    if (method === "GET") {
      if (!action) return { data: await client.session.get({ sessionID }, options) }
      if (action === "message") return client.message.list({ sessionID, ...query, ...(query.limit ? { limit: Number(query.limit) } : {}) }, options)
      const message = action.match(/^message\/([^/]+)$/)
      if (message) return { data: await client.session.message.get({ sessionID, messageID: decodeURIComponent(message[1]) }, options) }
      if (action === "diff") return { data: await client.session.diff({ sessionID, ...query }, options) }
    }
    if (method === "POST") {
      if (action === "prompt") return { data: await client.session.prompt({ ...body, sessionID }, options) }
      if (action === "agent") return client.session.switchAgent({ ...body, sessionID }, options)
      if (action === "model") return client.session.switchModel({ ...body, sessionID }, options)
      if (action === "interrupt") return client.session.interrupt({ sessionID, resume: query.resume === "true" }, options)
      const form = action.match(/^form\/([^/]+)\/reply$/)
      if (form) return client.session.form.reply({ ...body, sessionID, formID: decodeURIComponent(form[1]) }, options)
      const permission = action.match(/^permission\/([^/]+)\/reply$/)
      if (permission) return client.permission.reply({ ...body, sessionID, requestID: decodeURIComponent(permission[1]) }, options)
    }
    const form = action.match(/^form\/([^/]+)$/)
    if (method === "DELETE" && form) return client.session.form.cancel({ sessionID, formID: decodeURIComponent(form[1]) }, options)
  }
  if (path === "/pocket/select" && method === "POST" && typeof body.sessionId === "string") {
    if (context.ui.tabs?.enabled()) context.ui.tabs.focus(body.sessionId)
    context.ui.router.navigate({ type: "session", sessionID: body.sessionId })
    return { ok: true }
  }
  throw Object.assign(new Error("Unknown relay operation"), { statusCode: 404 })
}

export async function startRelay(context, token) {
  const authorization = `Basic ${Buffer.from(`opencode:${token}`).toString("base64")}`
  const streams = new Set()
  const send = (res, status, data) => {
    res.writeHead(status, { "Content-Type": "application/json" })
    res.end(JSON.stringify(data))
  }
  const server = http.createServer(async (req, res) => {
    const received = Buffer.from(req.headers.authorization || "")
    const expected = Buffer.from(authorization)
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) return send(res, 401, { error: "Unauthorized" })
    const url = new URL(req.url, "http://localhost")
    if (req.method === "GET" && url.pathname === "/api/event") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" })
      const stream = new SSEClient(res, () => streams.delete(stream))
      streams.add(stream)
      req.on("close", () => stream.detach())
      stream.write('data: {"type":"server.connected","data":{}}\n\n')
      return
    }
    const controller = new AbortController()
    res.on("close", () => controller.abort())
    try {
      let size = 0
      const chunks = []
      for await (const chunk of req) {
        size += chunk.length
        if (size > 16 * 1024 * 1024) throw Object.assign(new Error("Relay body is too large"), { statusCode: 413 })
        chunks.push(chunk)
      }
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
      const data = await relayRequest(context, req.method, url, body, controller.signal)
      if (data === undefined) { res.writeHead(204); res.end() }
      else send(res, 200, data)
    } catch (error) {
      if (!res.destroyed) send(res, error.statusCode || 502, { error: error.message || "OpenCode request failed" })
    }
  })
  const stopEvents = context.data.listen(({ details }) => {
    const frame = `data: ${JSON.stringify(details)}\n\n`
    for (const stream of streams) stream.write(frame)
  })
  const heartbeat = setInterval(() => {
    for (const stream of streams) if (!stream.blocked) stream.write(": heartbeat\n\n")
  }, 15_000)
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", resolve)
    })
  } catch (error) {
    clearInterval(heartbeat)
    stopEvents()
    throw error
  }
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close() {
      clearInterval(heartbeat)
      stopEvents()
      for (const stream of streams) stream.destroy()
      server.closeAllConnections?.()
      server.close()
    },
  }
}
