import { EventEmitter } from "node:events"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

export class OpenCodeDiscovery extends EventEmitter {
  constructor(options = {}) {
    super()
    this.file = options.file || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "opencode", "service.json")
    this.endpoint = null
    this.timer = null
    this.running = false
    this.scanning = false
  }

  async scan() {
    if (this.scanning || !this.running) return
    this.scanning = true
    let endpoint = null
    try {
      const info = JSON.parse(await readFile(this.file, "utf8"))
      const url = new URL(info.url)
      if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1"
      const host = url.hostname.replace(/^\[|\]$/g, "")
      if (url.protocol === "http:" && url.port && ["127.0.0.1", "localhost", "::1"].includes(host)) {
        const headers = info.password ? { Authorization: `Basic ${Buffer.from(`opencode:${info.password}`).toString("base64")}` } : {}
        const response = await fetch(`${url.origin}/api/info`, { headers, signal: AbortSignal.timeout(2000) })
        const health = await response.json()
        if (response.ok && /^2\./.test(health.version) && health.pid === info.pid) endpoint = { url: url.origin, password: info.password || "", pid: info.pid }
      }
    } catch (error) {
      if (error.code && !["ENOENT", "ECONNREFUSED"].includes(error.code)) this.emit("error", new Error("Could not read the OpenCode service registration"))
    } finally {
      this.scanning = false
    }
    if (!this.running || JSON.stringify(endpoint) === JSON.stringify(this.endpoint)) return
    const previous = this.endpoint
    this.endpoint = endpoint
    if (previous) this.emit("down", previous)
    if (endpoint) this.emit("up", endpoint)
  }

  start() {
    if (this.running) return
    this.running = true
    void this.scan()
    this.timer = setInterval(() => void this.scan(), 3000)
    this.timer.unref?.()
  }

  stop() {
    this.running = false
    clearInterval(this.timer)
    this.timer = null
    this.endpoint = null
  }
}
