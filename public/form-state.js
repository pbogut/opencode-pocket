export function initialFormAnswers(form, saved = {}) {
  return Object.assign(Object.fromEntries(form.fields.filter((field) => field.default !== undefined).map((field) => [field.key, field.default])), saved)
}

export function activeFormFields(form, answers) {
  const active = new Set()
  return form.fields.filter((field) => {
    const visible = (field.when || []).every((condition) => {
      if (!active.has(condition.key) || answers[condition.key] === undefined) return false
      const value = answers[condition.key]
      const matches = Array.isArray(value) ? value.includes(condition.value) : value === condition.value
      return condition.op === "eq" ? matches : !matches
    })
    if (visible) active.add(field.key)
    return visible
  })
}

export function formReply(form, values) {
  const answer = Object.create(null)
  for (const field of activeFormFields(form, values)) {
    if (field.type === "external") continue
    const value = values[field.key]
    const empty = value === undefined || value === "" || Array.isArray(value) && value.length === 0
    const fail = (message) => { throw new Error(`${field.title || field.key}: ${message}`) }
    if (empty && field.required) fail("an answer is required")
    if (value === undefined || value === "" && field.type !== "string") continue
    if (field.type === "number" || field.type === "integer") {
      const number = Number(value)
      if (!Number.isFinite(number) || field.type === "integer" && !Number.isInteger(number)) fail("enter a valid number")
      if (field.minimum !== undefined && number < field.minimum || field.maximum !== undefined && number > field.maximum) fail("number is outside the allowed range")
      answer[field.key] = number
    } else {
      if (field.type === "string") {
        if (typeof value !== "string") fail("enter text")
        if (field.minLength !== undefined && value.length < field.minLength || field.maxLength !== undefined && value.length > field.maxLength) fail("check the answer length")
        if (field.pattern && !new RegExp(field.pattern).test(value)) fail("answer does not match the required format")
      }
      if (field.type === "boolean" && typeof value !== "boolean") fail("choose Yes or No")
      if (field.type === "multiselect") {
        if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) fail("choose valid options")
        if (field.minItems !== undefined && value.length < field.minItems || field.maxItems !== undefined && value.length > field.maxItems) fail("check the number of selected options")
      }
      if (field.options && field.custom !== true) {
        const choices = new Set(field.options.map((option) => option.value))
        if ((Array.isArray(value) ? value : [value]).some((item) => !choices.has(item))) fail("choose one of the listed options")
      }
      answer[field.key] = value
    }
  }
  return answer
}
