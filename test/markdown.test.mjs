import { test } from "bun:test"
import assert from "node:assert/strict"
import { applyMessagePatch } from "../public/event-stream.js"
import { renderMarkdown } from "../public/markdown.js"

test("a streamed table gains headers, alignment and formatted cells as the text arrives", () => {
  let messages = [{ info: { id: "a" }, parts: [{ type: "text", id: "a:0", text: "| Task | Owner | Count |\n" }] }]
  const render = () => renderMarkdown(messages[0].parts[0])
  const append = (text) => {
    messages = applyMessagePatch(messages, { changes: [{ id: "a", append: [[0, text]] }] })
  }
  assert.doesNotMatch(render(), /<table>/)
  append("| :--- | :---:")
  assert.doesNotMatch(render(), /<table>/)
  append(" | ---: |\n| **A** \\| B | `me` | 12 |")
  const html = render()
  assert.match(html, /<div class="table-scroll"[^>]*><table>/)
  assert.match(html, /<th style="text-align:left">Task<\/th>/)
  assert.match(html, /<td style="text-align:left"><strong>A<\/strong> \| B<\/td>/)
  assert.match(html, /<td style="text-align:center"><code>me<\/code><\/td>/)
  assert.match(html, /<td style="text-align:right">12<\/td>/)
  assert.equal(html, renderMarkdown({ text: messages[0].parts[0].text }))
})

test("Markdown formats prose and leaves code examples literal", () => {
  const html = renderMarkdown({ text: [
    "## Results", "", "> *Ready*", "", "- one", "- ~~two~~", "",
    "```html", "<b>example</b>", "A | B", "--- | ---", "```",
  ].join("\n") })
  assert.match(html, /<h2>Results<\/h2>/)
  assert.match(html, /<blockquote>\s*<p><em>Ready<\/em><\/p>/)
  assert.match(html, /<ul>\s*<li>one<\/li>\s*<li><s>two<\/s><\/li>/)
  assert.match(html, /<pre><code class="language-html">&lt;b&gt;example&lt;\/b&gt;/)
  assert.doesNotMatch(html, /<table>/)
})

test("Markdown escapes HTML and alt text, and only links to web and mail addresses", () => {
  const html = renderMarkdown({ text: [
    '<img src=x onerror="alert(1)">', "![<script>](https://example.org/pixel)",
    "[run](javascript:alert(1))", "[run](javascript&#58;alert(1))", "[data](data:image/png;base64,abc)",
    "[file](file:///path)", "[local](/api/state)", "[mail](mailto:a@example.org)",
    "[docs](https://example.org/?a=1&b=2)", "http://example.org/",
  ].join("\n") })
  assert.doesNotMatch(html, /<img|<script|\/pixel/)
  assert.match(html, /&lt;img/)
  assert.match(html, /&lt;script&gt;/)
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]), [
    "mailto:a@example.org", "https://example.org/?a=1&amp;b=2", "http://example.org/",
  ])
  assert.match(html, /target="_blank" rel="noopener noreferrer"/)
})
