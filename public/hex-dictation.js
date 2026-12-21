export function canRecordAudio() {
  return Boolean(navigator.mediaDevices?.getUserMedia && window.AudioContext && window.AudioWorkletNode)
}

export async function hexAvailable() {
  try {
    const response = await fetch("/api/dictation", { signal: AbortSignal.timeout(4000) })
    return response.ok && (await response.json()).available === true
  } catch {
    return false
  }
}

async function post(action, id, body) {
  const response = await fetch(`/api/dictation/${action}`, {
    method: "POST", body, redirect: "error", keepalive: action === "cancel",
    headers: { "X-Pocket-Dictation": id, "Content-Type": "application/octet-stream" },
    signal: AbortSignal.timeout(action === "finish" ? 130_000 : 7000),
  })
  if (!response.ok) throw new Error("Dictation interrupted")
  return response.json()
}

export class HexRecorder {
  constructor({ ontext, onend }) {
    this.ontext = ontext
    this.onend = onend
    this.pending = []
    this.preview = ""
  }

  // Only return false while it's still safe to start Web Speech instead.
  async start() {
    // Unlock Web Audio during the tap. Only ask for the mic once Hex accepts.
    try {
      this.context = new AudioContext({ sampleRate: 16000 })
      if (this.context.sampleRate !== 16000 || !this.context.audioWorklet) throw new Error()
      this.context.resume().catch(() => this.fail())
      const { id } = await post("start", "new")
      if (!id) throw new Error()
      if (this.closed) {
        post("cancel", id).catch(() => {})
        return true
      }
      this.id = id
    } catch {
      this.abort()
      return false
    }

    try {
      // Hex leases streams for ten seconds. A permission prompt can take longer.
      this.heartbeat = setInterval(() => post("heartbeat", this.id).catch(() => clearInterval(this.heartbeat)), 4000)
      await this.context.audioWorklet.addModule("/dictation-worklet.js")
      if (this.closed) return true
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
      if (this.closed) {
        for (const track of mic.getTracks()) track.stop()
        return true
      }
      clearInterval(this.heartbeat)
      this.mic = mic
      for (const track of mic.getTracks()) track.onended = () => this.fail()
      // Recheck the lease after permission, before feeding any samples to Hex.
      // A refused prompt or an explicit stop must never start another engine.
      try {
        await post("heartbeat", this.id)
      } catch {
        if (this.closed) return true
        this.abort()
        return false
      }
      if (this.closed) return true
      this.node = new AudioWorkletNode(this.context, "dictation", { channelCount: 1, channelCountMode: "explicit" })
      this.node.onprocessorerror = () => this.fail()
      this.node.port.onmessage = ({ data }) => {
        if (this.closed || this.flushed) return
        if (data === null) return this.finishCapture()
        if (!this.stopping) this.watchAudio()
        this.pending.push(data)
        if (this.pending.length > 25) return this.fail()
        this.drain()
      }
      this.source = this.context.createMediaStreamSource(mic)
      this.source.connect(this.node)
      this.node.connect(this.context.destination)
      this.watchAudio()
    } catch (error) {
      this.fail(error.name === "NotAllowedError" ? "Microphone permission was denied" : "Could not start dictation")
    }
    return true
  }

  // A phone can suspend the audio context without ending the mic track.
  watchAudio() {
    clearTimeout(this.audioTimer)
    this.audioTimer = setTimeout(() => this.fail(), 6000)
  }

  finishCapture() {
    this.releaseMic()
    this.flushed = true
    this.drain()
  }

  async drain() {
    if (this.sending) return
    this.sending = true
    try {
      // One upload at a time keeps samples ordered. Batch on slow connections.
      while (this.pending.length && !this.closed) {
        const { text } = await post("audio", this.id, new Blob(this.pending.splice(0)))
        if (!this.closed && text !== this.preview) {
          this.preview = text
          this.ontext(text)
        }
      }
      if (this.flushed && !this.closed) {
        const text = (await post("finish", this.id)).text.trim()
        if (this.closed) return
        this.closed = true
        this.ontext(text)
        this.onend(text ? "" : "No speech detected")
      }
    } catch {
      this.fail()
    } finally {
      this.sending = false
    }
  }

  stop() {
    if (this.closed || this.stopping) return
    if (!this.node) {
      this.abort()
      this.onend()
      return
    }
    this.stopping = true
    this.node.port.postMessage("stop")
    for (const track of this.mic.getTracks()) track.stop()
    // Backgrounding can suspend the worklet before it flushes its last block.
    // Still finish the audio already queued instead of cancelling the stream.
    clearTimeout(this.audioTimer)
    this.audioTimer = setTimeout(() => this.finishCapture(), 1500)
  }

  releaseMic() {
    clearInterval(this.heartbeat)
    clearTimeout(this.audioTimer)
    for (const track of this.mic?.getTracks() || []) track.stop()
    this.source?.disconnect()
    this.node?.disconnect()
    this.context?.close().catch(() => {})
  }

  abort() {
    if (this.closed) return
    this.closed = true
    this.releaseMic()
    if (this.id) post("cancel", this.id).catch(() => {})
  }

  fail(message = "Dictation interrupted") {
    if (this.closed) return
    this.abort()
    this.onend(message)
  }
}
