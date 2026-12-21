import assert from "node:assert/strict"
import { test } from "bun:test"

test("the microphone sends signed little-endian PCM and flushes the last short block on stop", async () => {
  const messages = []
  let Processor
  globalThis.AudioWorkletProcessor = class {
    port = { postMessage: (data) => messages.push(data) }
  }
  globalThis.registerProcessor = (name, type) => { Processor = type }
  try {
    await import("../public/dictation-worklet.js")
    const recorder = new Processor()
    const samples = new Float32Array(3202)
    samples.set([-2, 1, 0.5, -0.5])
    samples[3201] = -1
    recorder.process([[samples.subarray(0, 128)]])
    assert.equal(messages.length, 0)
    recorder.process([[samples.subarray(128)]])
    assert.equal(messages[0].byteLength, 6400)
    assert.deepEqual([...new Uint8Array(messages[0], 0, 8)], [0, 128, 255, 127, 0, 64, 0, 192])
    recorder.port.onmessage()
    assert.deepEqual([...new Uint8Array(messages[1])], [0, 0, 0, 128])
    assert.equal(messages[2], null)
    assert.equal(recorder.process([[samples]]), false)
  } finally {
    delete globalThis.registerProcessor
    delete globalThis.AudioWorkletProcessor
  }
})
