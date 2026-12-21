// The AudioContext resamples the microphone to 16 kHz. Send 200 ms at a time.
class DictationProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = new DataView(new ArrayBuffer(3200 * 2))
    this.offset = 0
    this.stopped = false
    this.port.onmessage = () => {
      this.stopped = true
      if (this.offset) this.flush()
      this.port.postMessage(null)
    }
  }

  flush() {
    const data = this.samples.buffer.slice(0, this.offset)
    this.port.postMessage(data, [data])
    this.offset = 0
  }

  process(inputs) {
    if (this.stopped) return false
    const channel = inputs[0][0]
    if (!channel) return true
    for (const sample of channel) {
      const value = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)))
      this.samples.setInt16(this.offset, value, true)
      this.offset += 2
      if (this.offset === this.samples.byteLength) this.flush()
    }
    return true
  }
}

registerProcessor("dictation", DictationProcessor)
