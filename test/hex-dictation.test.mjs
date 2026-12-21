import assert from "node:assert/strict"
import { afterEach, beforeEach, test } from "bun:test"
import { HexRecorder } from "../public/hex-dictation.js"

const original = { fetch, navigator }
let track, recorder, calls, words, ended, request

beforeEach(() => {
  track = { stopped: false, stop() { this.stopped = true } }
  globalThis.navigator = { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } }
  globalThis.AudioContext = class {
    sampleRate = 16000
    audioWorklet = { addModule: async () => {} }
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} } }
  }
  globalThis.AudioWorkletNode = class {
    port = { postMessage() {} }
    connect() {}
    disconnect() {}
  }
  calls = []
  words = []
  ended = Promise.withResolvers()
  request = (action) => Response.json(action === "start" ? { id: "stream" } : {})
  globalThis.fetch = async (path, options) => {
    const action = path.split("/").at(-1)
    calls.push(action)
    return request(action, options)
  }
  recorder = new HexRecorder({ ontext: (text) => words.push(text), onend: ended.resolve })
})

afterEach(() => {
  recorder.abort()
  Object.assign(globalThis, original)
  delete globalThis.AudioContext
  delete globalThis.AudioWorkletNode
})

test("only fall back before microphone capture", async () => {
  request = () => Response.json({ id: null })
  navigator.mediaDevices.getUserMedia = () => assert.fail("Should not request the mic")
  assert.equal(await recorder.start(), false)
  assert.deepEqual(calls, ["start"])
})

test("permission denial cancels the Hex stream without switching engines", async () => {
  navigator.mediaDevices.getUserMedia = () => { throw new DOMException("Denied", "NotAllowedError") }
  assert.equal(await recorder.start(), true)
  assert.equal(await ended.promise, "Microphone permission was denied")
  assert.deepEqual(calls, ["start", "cancel"])
})

test("abort during permission prompt releases a late microphone grant", async () => {
  const prompt = Promise.withResolvers()
  const grant = Promise.withResolvers()
  navigator.mediaDevices.getUserMedia = () => { prompt.resolve(); return grant.promise }
  const starting = recorder.start()
  await prompt.promise
  recorder.abort()
  grant.resolve({ getTracks: () => [track] })
  await starting
  assert.equal(track.stopped, true)
  assert.deepEqual(calls, ["start", "cancel"])
})

test("Hex disappearing during microphone permission allows fallback before sending any audio", async () => {
  const prompt = Promise.withResolvers()
  const grant = Promise.withResolvers()
  navigator.mediaDevices.getUserMedia = () => { prompt.resolve(); return grant.promise }
  const starting = recorder.start()
  await prompt.promise
  request = () => new Response(null, { status: 409 })
  grant.resolve({ getTracks: () => [track] })
  assert.equal(await starting, false)
  assert.equal(track.stopped, true)
  assert.deepEqual(calls, ["start", "heartbeat", "cancel"])
})

test("an explicit stop during the lease check prevents fallback", async () => {
  const check = Promise.withResolvers()
  const result = Promise.withResolvers()
  request = (action) => {
    if (action !== "heartbeat") return Response.json({ id: "stream" })
    check.resolve()
    return result.promise
  }
  const starting = recorder.start()
  await check.promise
  recorder.stop()
  result.resolve(new Response(null, { status: 409 }))
  assert.equal(await starting, true)
  assert.equal(track.stopped, true)
  assert.deepEqual(calls, ["start", "heartbeat", "cancel"])
})

test("stop flushes ordered audio before finalizing and releases the mic while waiting", async () => {
  await recorder.start()
  const first = Promise.withResolvers()
  const uploads = []
  request = async (action, { body }) => {
    if (action === "finish") return Response.json({ text: "Done." })
    uploads.push([...new Uint8Array(await body.arrayBuffer())])
    if (uploads.length === 1) return first.promise
    return Response.json({ text: "Done" })
  }
  const push = (data) => recorder.node.port.onmessage({ data })
  push(new Uint8Array([0, 1]))
  push(new Uint8Array([2, 3]))
  recorder.stop()
  assert.equal(track.stopped, true)
  push(new Uint8Array([4, 5]))
  push(null)
  assert.deepEqual(calls, ["start", "heartbeat", "audio"])
  first.resolve(Response.json({ text: "Do" }))
  assert.equal(await ended.promise, "")
  assert.deepEqual(calls, ["start", "heartbeat", "audio", "audio", "finish"])
  assert.deepEqual(uploads, [[0, 1], [2, 3, 4, 5]])
  assert.deepEqual(words, ["Do", "Done", "Done."])
})

test("an empty final result retracts a tentative preview", async () => {
  await recorder.start()
  request = (action) => Response.json({ text: action === "audio" ? "Tentative" : "" })
  recorder.node.port.onmessage({ data: new Uint8Array([0, 1]) })
  recorder.stop()
  recorder.node.port.onmessage({ data: null })
  assert.equal(await ended.promise, "No speech detected")
  assert.deepEqual(words, ["Tentative", ""])
})

test("a suspended worklet after stop still finishes previously uploaded audio", async () => {
  await recorder.start()
  request = (action) => Response.json({ text: action === "finish" ? "Final only." : "" })
  recorder.node.port.onmessage({ data: new Uint8Array([0, 1]) })
  recorder.stop()
  assert.equal(track.stopped, true)
  assert.equal(await ended.promise, "")
  assert.deepEqual(words, ["Final only."])
  assert.deepEqual(calls, ["start", "heartbeat", "audio", "finish"])
})

test("failed audio upload stops the microphone and preserves the preview", async () => {
  await recorder.start()
  request = () => Response.json({ text: "Draft" })
  recorder.pending.push(new Uint8Array([0, 1]))
  await recorder.drain()
  request = () => new Response(null, { status: 409 })
  recorder.node.port.onmessage({ data: new Uint8Array([2, 3]) })
  assert.equal(await ended.promise, "Dictation interrupted")
  assert.equal(track.stopped, true)
  assert.deepEqual(words, ["Draft"])
  assert.deepEqual(calls, ["start", "heartbeat", "audio", "audio", "cancel"])
})
