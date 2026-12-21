import { randomUUID } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { parseSSE } from "./opencode.mjs"

function discoveryFile() {
  const { HEX_APPLICATION_SUPPORT_DIR, XDG_DATA_HOME, APPDATA } = process.env
  if (HEX_APPLICATION_SUPPORT_DIR) return join(HEX_APPLICATION_SUPPORT_DIR, "local-api.json")
  const root = process.platform === "darwin" ? join(homedir(), "Library", "Application Support")
    : process.platform === "win32" ? APPDATA || join(homedir(), "AppData", "Roaming")
    : XDG_DATA_HOME || join(homedir(), ".local", "share")
  return join(root, "hex", "local-api.json")
}

async function discover(file) {
  const info = await stat(file)
  if (!info.isFile() || info.size > 4096 || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) return
  const { apiVersion, port, token, pid } = JSON.parse(await readFile(file, "utf8"))
  if (apiVersion !== "2" || !Number.isInteger(port) || port < 1 || port > 65535
    || !Number.isSafeInteger(pid) || pid <= 0 || typeof token !== "string" || !token) return
  process.kill(pid, 0)
  return { port, token }
}

async function request(hex, path, { body, signal = AbortSignal.timeout(2000), read = false } = {}) {
  const headers = { Authorization: `Bearer ${hex.token}` }
  if (hex.ownerToken) headers["X-Hex-Stream-Token"] = hex.ownerToken
  if (body) headers["Content-Type"] = typeof body === "string" ? "application/json" : "application/octet-stream"
  const response = await fetch(`http://127.0.0.1:${hex.port}${path}`, {
    method: read ? "GET" : "POST", headers, body, signal, redirect: "error", proxy: false,
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error("Hex request failed")
  }
  return response
}

// Hex permits one live stream. Only its creator gets the independent Pocket ID.
export class HexDictation {
  constructor(file = discoveryFile()) {
    this.file = file
    this.current = null
  }

  async available() {
    try {
      const hex = await discover(this.file)
      if (!hex) return false
      const caps = await request(hex, "/capabilities", { read: true })
      return (await caps.json()).streams === true
    } catch {
      return false
    }
  }

  async start() {
    if (this.current || this.starting) return null
    this.starting = true
    try {
      const hex = await discover(this.file)
      if (!hex) return null
      const response = await request(hex, "/streams", {
        body: JSON.stringify({ sampleRate: 16000, sampleFormat: "s16le" }),
      })
      const { id, ownerToken } = await response.json()
      if (!Number.isSafeInteger(id) || typeof ownerToken !== "string" || !ownerToken) return null
      const stream = {
        ...hex, ownerToken, path: `/streams/${id}`, key: randomUUID(),
        controller: new AbortController(), text: "", finishing: false,
      }
      this.current = stream
      this.renew(stream)
      this.watch(stream).catch(() => {
        if (!stream.finishing) this.cancel(stream.key)
      })
      return stream.key
    } catch {
      // Missing, stopped, busy or without a loaded model. No audio has been sent.
      return null
    } finally {
      this.starting = false
    }
  }

  renew(stream) {
    clearTimeout(stream.timer)
    stream.timer = setTimeout(() => this.cancel(stream.key), 12_000)
    stream.timer.unref()
  }

  // Return the latest preview with each audio acknowledgement. Keep it off
  // Pocket's shared event feed, including for other tabs on the same session.
  async watch(stream) {
    const response = await request(stream, `${stream.path}/events`, { read: true, signal: stream.controller.signal })
    const segments = new Map()
    for await (const event of parseSSE(response.body)) {
      if (event.type === "partial") segments.set(event.segment, event.stable + event.tentative)
      else if (event.type === "segment") segments.set(event.segment, event.text)
      else if (event.type === "error" || event.type === "cancelled") break
      else continue
      stream.text = [...segments.values()].join(" ").trim()
    }
    if (!stream.finishing) this.cancel(stream.key)
  }

  async send(key, action, body) {
    const stream = this.current
    if (!stream || stream.key !== key || stream.finishing) return null
    stream.finishing = action === "finish"
    if (stream.finishing) clearTimeout(stream.timer)
    else this.renew(stream)
    try {
      const signal = AbortSignal.any([stream.controller.signal, AbortSignal.timeout(stream.finishing ? 125_000 : 5000)])
      const response = await request(stream, `${stream.path}/${action}`, { body, signal })
      if (action !== "finish") return { text: stream.text }
      const { text } = await response.json()
      if (typeof text !== "string") throw new Error("Missing transcript")
      this.release(stream)
      return { text }
    } catch {
      this.cancel(key)
      return null
    }
  }

  release(stream) {
    if (this.current === stream) this.current = null
    clearTimeout(stream.timer)
    stream.controller.abort()
  }

  async cancel(key) {
    const stream = this.current
    if (!stream || stream.key !== key) return
    this.release(stream)
    try {
      await request(stream, `${stream.path}/cancel`)
    } catch {
      // Hex also expires abandoned streams after ten seconds.
    }
  }

  close() {
    return this.cancel(this.current?.key)
  }
}
