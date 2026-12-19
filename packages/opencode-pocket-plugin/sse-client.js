const MAX_PENDING_BYTES = 8 * 1024 * 1024
const MAX_PENDING_FRAMES = 1024

export class SSEClient {
  constructor(response, onClose = () => {}) {
    this.response = response
    this.onClose = onClose
    this.blocked = false
    this.pending = []
    this.pendingBytes = 0
    this.closed = false
    this.handleDrain = () => this.drain()
    response.on("drain", this.handleDrain)
  }

  write(frame) {
    if (this.closed) return false
    if (this.blocked) {
      // The socket already accepted the write that returned false. Queue only
      // subsequent frames, and let a truly stalled peer reconnect for a baseline.
      if (typeof frame === "string") this.pendingBytes += Buffer.byteLength(frame)
      if (this.pendingBytes > MAX_PENDING_BYTES || this.pending.length >= MAX_PENDING_FRAMES) {
        this.destroy()
        return false
      }
      this.pending.push(frame)
      return true
    }

    try {
      const data = typeof frame === "function" ? frame() : frame
      if (data && !this.response.write(data)) {
        this.blocked = true
        this.timeout = setTimeout(() => this.destroy(), 45_000)
        this.timeout.unref()
      }
      return true
    } catch {
      this.destroy()
      return false
    }
  }

  drain() {
    if (this.closed) return
    clearTimeout(this.timeout)
    this.blocked = false
    while (!this.blocked && this.pending.length) {
      const frame = this.pending.shift()
      if (typeof frame === "string") this.pendingBytes -= Buffer.byteLength(frame)
      this.write(frame)
    }
  }

  finish(method) {
    if (this.closed) return false
    this.closed = true
    clearTimeout(this.timeout)
    this.pending.length = 0
    this.pendingBytes = 0
    this.response.off("drain", this.handleDrain)
    this.onClose()
    method?.call(this.response)
    return true
  }

  detach() {
    return this.finish()
  }

  end() {
    return this.finish(this.response.end)
  }

  destroy() {
    return this.finish(this.response.destroy)
  }
}
