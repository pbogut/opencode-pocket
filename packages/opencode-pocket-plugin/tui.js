import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { startRelay } from "./relay.js"

const PLUGIN_VERSION = "0.1.0"
const DEFAULT_POCKET_URL = "http://127.0.0.1:8787"
const ROUTE_POLL_MS = 150
const HEARTBEAT_MS = 5_000
const RETRY_MS = 750
const run = promisify(execFile)

export async function herdrLabel(terminalId, execute = run) {
  if (!terminalId) return ""
  try {
    const { stdout } = await execute("hc", ["ls", "--json"], { timeout: 1_000 })
    const terminal = JSON.parse(stdout).terminals.find((item) => item.address === terminalId)
    return typeof terminal?.where === "string" ? terminal.where.trim() : ""
  } catch {
    return ""
  }
}

function expandHome(value, home) {
  if (value === "~") return home
  if (value.startsWith("~/")) return join(home, value.slice(2))
  return resolve(value)
}

export function resolveOptions(options = {}, env = process.env, home = homedir()) {
  const optionUrls = options.pocketUrls
  const optionUrl = options.pocketUrl || options.url
  const envUrls = env.OPENCODE_POCKET_URLS
  const values = optionUrls
    ? Array.isArray(optionUrls) ? optionUrls : String(optionUrls).split(",")
    : optionUrl ? [optionUrl]
      : envUrls ? String(envUrls).split(",")
        : [env.OPENCODE_POCKET_URL || DEFAULT_POCKET_URL]
  const stateHome = env.XDG_STATE_HOME || join(home, ".local", "state")
  const tokenFile = expandHome(
    options.tokenFile || env.OPENCODE_POCKET_TOKEN_FILE || join(stateHome, "opencode-pocket", "plugin-token"),
    home,
  )

  try {
    const pocketUrls = [...new Set(values.map((value) => new URL(String(value).trim()).origin))]
    if (pocketUrls.length === 0) return null
    return { pocketUrl: pocketUrls[0], pocketUrls, tokenFile }
  } catch {
    return null
  }
}

export function routeState(route) {
  const name = typeof route?.type === "string" ? route.type : "unknown"
  return {
    route: name,
    ...(name === "session" && typeof route?.sessionID === "string"
      ? { sessionId: route.sessionID }
      : {}),
  }
}

export function healthOrigin(result) {
  for (const value of result?.urls || []) {
    try {
      const target = new URL(value)
      const host = target.hostname.replace(/^\[|\]$/g, "")
      if (target.protocol === "http:" && target.port && ["127.0.0.1", "localhost", "::1"].includes(host)) return target.origin
    } catch {}
  }
}

async function setup(api) {
  const config = resolveOptions(api.options)
  if (!config) return
  const [identity, updateIdentity] = api.storage.memory("terminal", { initial: { nonce: randomUUID(), sequence: 0 } })

  let disposed = false
  let serverUrl
  let token
  let discoveryTimer
  let discoveryPromise
  let relay
  let relayToken
  let terminalLabel = ""
  let labelRefreshAt = 0
  let warnedRemoteServer = false
  const targets = config.pocketUrls.map((pocketUrl) => ({ pocketUrl, queue: [], sending: false }))
  let current = routeState(api.ui.router.current())
  let currentKey = JSON.stringify(current)

  const loadToken = async () => {
    const fromEnv = process.env.OPENCODE_POCKET_TOKEN?.trim()
    if (fromEnv) return fromEnv
    return (await readFile(config.tokenFile, "utf8")).trim()
  }

  const report = (state) => {
    updateIdentity((draft) => { draft.sequence++ })
    return { ...state, terminalLabel, instanceNonce: identity.nonce, sequence: identity.sequence, pluginVersion: PLUGIN_VERSION }
  }

  const request = async (target, method, body, timeoutMs) => {
    const controller = new AbortController()
    target.activeController = controller
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(`${target.pocketUrl}/api/plugin/tui-state`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`Pocket returned ${response.status}`)
    } finally {
      clearTimeout(timeout)
      if (target.activeController === controller) target.activeController = undefined
    }
  }

  const flush = (target) => {
    if (disposed || target.sending || !serverUrl || !relay || target.queue.length === 0) return target.flushPromise
    target.sending = true
    target.flushPromise = (async () => {
      try {
        if (!token) throw new Error("Pocket plugin token is empty")
        while (!disposed && target.queue.length > 0) {
          const item = target.queue[0]
          await request(target, "POST", { serverUrl, relayUrl: relay.url, directory: api.location?.directory || api.data.location.default().directory, ...item }, 2_000)
          if (target.queue[0] === item) target.queue.shift()
        }
      } catch {
        if (!disposed && !target.retryTimer) {
          target.retryTimer = setTimeout(() => {
            target.retryTimer = undefined
            void flush(target)
          }, RETRY_MS)
        }
      } finally {
        target.sending = false
      }
    })()
    return target.flushPromise
  }

  const enqueue = (state) => {
    const item = report(state)
    for (const target of targets) {
      target.queue.splice(0, target.queue.length, item)
      void flush(target)
    }
  }

  const discover = () => {
    if (disposed || discoveryPromise) return discoveryPromise || Promise.resolve()
    clearTimeout(discoveryTimer)
    discoveryTimer = undefined
    discoveryPromise = (async () => {
      try {
        const health = await api.client.server.info({ signal: AbortSignal.timeout(2_000) })
        if (disposed) return
        serverUrl = healthOrigin(health)
        if (!serverUrl && !warnedRemoteServer) {
          warnedRemoteServer = true
          api.ui.toast.show({
            title: "OpenCode Pocket",
            message: "Pocket requires a local OpenCode 2.0 server.",
            variant: "warning",
            duration: 8_000,
          })
        }
        const nextToken = await loadToken()
        if (disposed) return
        if (!nextToken) throw new Error("Pocket plugin token is empty")
        if (serverUrl && (!relay || relayToken !== nextToken)) {
          relay?.close()
          relay = await startRelay(api, nextToken)
          relayToken = nextToken
        }
        token = nextToken
        if (serverUrl && process.env.HC_TERMINAL_ID && Date.now() >= labelRefreshAt) {
          labelRefreshAt = Date.now() + 60_000
          terminalLabel = await herdrLabel(process.env.HC_TERMINAL_ID)
        }
      } catch {
        serverUrl = undefined
      }
      if (disposed) return
      if (serverUrl && relay) enqueue(current)
      else discoveryTimer = setTimeout(() => void discover(), RETRY_MS)
    })().finally(() => { discoveryPromise = undefined })
    return discoveryPromise
  }

  enqueue(current)
  void discover()

  const poll = setInterval(() => {
    try {
      const next = routeState(api.ui.router.current())
      const key = JSON.stringify(next)
      if (key === currentKey) return
      current = next
      currentKey = key
      enqueue(current)
    } catch {
      // Route reporting must never interfere with the TUI.
    }
  }, ROUTE_POLL_MS)

  const heartbeat = setInterval(() => void discover(), HEARTBEAT_MS)

  return async () => {
    disposed = true
    clearInterval(poll)
    clearInterval(heartbeat)
    clearTimeout(discoveryTimer)
    for (const target of targets) {
      clearTimeout(target.retryTimer)
    }
    await discoveryPromise
    await Promise.allSettled(targets.map((target) => target.flushPromise).filter(Boolean))
    relay?.close()

    if (!serverUrl) return
    try {
      token ||= await loadToken()
      if (!token) return
      const item = report(current)
      await Promise.allSettled(targets.map((target) => request(target, "DELETE", { serverUrl, ...item }, 1_000)))
    } catch {
      // Shutdown reporting is best effort.
    }
  }
}

export default {
  id: "opencode-pocket",
  setup,
}
