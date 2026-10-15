import { test } from "bun:test"
import assert from "node:assert/strict"
import { activeFormFields, formReply, initialFormAnswers } from "../public/form-state.js"

test("form replies preserve typed values, option values, defaults, and conditional fields", () => {
  const form = { fields: [
    { key: "enabled", type: "boolean", default: false, required: true },
    { key: "size", type: "integer", minimum: 1, when: [{ key: "enabled", op: "eq", value: true }] },
    { key: "choice", type: "string", options: [{ value: "internal", label: "Readable" }], required: true },
    { key: "hidden", type: "string", hidden: true, default: "fixed" },
    { key: "tags", type: "multiselect", options: [{ value: "a", label: "A" }], custom: true },
  ] }
  const answers = initialFormAnswers(form, { size: "4", choice: "internal", tags: ["custom"] })
  assert.equal(activeFormFields(form, answers).some((field) => field.key === "size"), false)
  assert.deepEqual({ ...formReply(form, answers) }, { enabled: false, choice: "internal", hidden: "fixed", tags: ["custom"] })
  assert.equal(formReply(form, { ...answers, enabled: true }).size, 4)
  assert.throws(() => formReply(form, { ...answers, choice: "Readable" }), /listed options/)
  assert.throws(() => formReply(form, { ...answers, enabled: true, size: "1.5" }), /valid number/)
})

test("inactive dependencies cannot activate later conditional fields", () => {
  const form = { fields: [
    { key: "a", type: "boolean" },
    { key: "b", type: "string", when: [{ key: "a", op: "eq", value: true }] },
    { key: "c", type: "string", required: true, when: [{ key: "b", op: "eq", value: "old" }] },
  ] }
  assert.deepEqual(activeFormFields(form, { a: false, b: "old" }).map((field) => field.key), ["a"])
})
