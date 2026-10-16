import { test } from "bun:test"
import assert from "node:assert/strict"
import { conversationMessages } from "../src/opencode-message.mjs"
import { latestModels } from "../public/model-state.js"

test("2.0 transcript preserves tools, reasoning, attachments and turn boundaries", () => {
  const messages = conversationMessages([
    { id: "a", type: "agent-switched", agent: "plan" },
    { id: "m", type: "model-switched", model: { providerID: "openai", id: "model", variant: "high" } },
    { id: "u", type: "user", text: "Look", files: [{ mime: "image/png", name: "shot.png", data: "AAAA" }] },
    { id: "u2", type: "user", text: "And this" },
    { id: "r", type: "assistant", time: { created: 10, completed: 30 }, content: [
      { type: "reasoning", text: "Thought", time: { created: 11 } },
      { type: "tool", id: "call", name: "bash", time: { created: 12, completed: 29 }, state: {
        status: "completed", input: { command: "pwd" }, content: [{ type: "text", text: "/project" }],
      } },
    ], snapshot: { files: ["src/file.js"] }, tokens: { input: 20, output: 10 }, cost: 0.1 },
    { id: "i", type: "idle", outcome: "succeeded" },
    { id: "u3", type: "user", text: "Next" },
    { id: "r2", type: "assistant", content: [{ type: "text", text: "Done" }] },
  ], { id: "ses_1" })
  assert.equal(messages[0].info.agent, "plan")
  assert.deepEqual(messages[0].info.model, { providerID: "openai", modelID: "model", variant: "high" })
  assert.equal(messages[0].parts[1].url, "data:image/png;base64,AAAA")
  assert.equal(messages[2].info.parentID, "u")
  assert.equal(messages[2].parts[0].time.end, 30)
  assert.equal(messages[2].parts[1].state.output, "/project")
  assert.deepEqual(messages[2].parts[2].files, ["src/file.js"])
  assert.equal(messages[4].info.parentID, "u3")
})

test("a paginated transcript derives prompt selections from provider steps without attributing synthetic input", () => {
  const messages = conversationMessages([
    { id: "u1", type: "user", text: "First", time: { created: 1 } },
    { id: "u2", type: "user", text: "Steered", time: { created: 2 } },
    { id: "a", type: "assistant", agent: "build", model: { providerID: "openai", id: "model", variant: "high" }, content: [] },
    { id: "s", type: "synthetic", text: "Continue", time: { created: 3 } },
    { id: "a2", type: "assistant", agent: "plan", model: { providerID: "other", id: "other" }, content: [] },
  ])
  assert.deepEqual(latestModels(messages).get("build"), { providerID: "openai", modelID: "model", variant: "high", messageId: "u2", created: 2 })
  assert.equal(latestModels(messages).has("plan"), false)
})
