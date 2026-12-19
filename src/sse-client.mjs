import { SSEClient } from "../packages/opencode-pocket-plugin/sse-client.js"

export { SSEClient }

export function sseEvent(type, payload) {
  return `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`
}
