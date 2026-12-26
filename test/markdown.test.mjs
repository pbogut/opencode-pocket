import { test } from "bun:test"
import assert from "node:assert/strict"
import { applyMessagePatch } from "../public/event-stream.js"
import { markdownImagePath, renderMarkdown } from "../public/markdown.js"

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

test("Mermaid waits for the closing fence and preserves the escaped diagram source", () => {
  const text = "````mermaid\nflowchart TD\n  A[<start>] --> B{Done?}\n  B -->|No| A\n"
  const [message] = applyMessagePatch([{ info: { id: "m" }, parts: [{ id: "p", type: "text", text }] }],
    { changes: [{ id: "m", append: [[0, "````\n\nMore text"]] }] })
  for (const suffix of ["", "``", "```\n", "~~~~", "    ````", "````code"]) {
    assert.doesNotMatch(renderMarkdown({ text: text + suffix }), /<figure/)
  }
  const html = renderMarkdown(message.parts[0])
  assert.match(html, /<figure class="mermaid-diagram"><pre><code class="language-mermaid">/)
  assert.match(html, /A\[&lt;start&gt;\] --&gt; B\{Done\?\}/)
  assert.match(html, /<\/figure>\s*<p>More text<\/p>/)
  assert.equal(markdownImagePath(message.parts[0], "start"), undefined)
})

test("only complete, nonempty Mermaid blocks within the size limit become diagrams", () => {
  const text = [
    "> ~~~Mermaid", "> sequenceDiagram", ">   A->>B: Ping", "> ~~~~", "",
    "```mermaid", "stateDiagram-v2", "[*] --> Ready", "```", "",
    "```js", "flowchart TD", "```", "```mermaid", "```", "",
    "```mermaid", "A".repeat(50_001), "```",
  ].join("\r\n")
  const html = renderMarkdown({ text })
  assert.equal(html.match(/<figure class="mermaid-diagram">/g)?.length, 2)
  assert.equal(html.match(/<pre>/g)?.length, 5)
})

test("a streamed blockquote needs the closing delimiter, even after an empty quote marker", () => {
  const text = "> ```mermaid\r\n> flowchart TD\r\n> A --> B\r\n> "
  for (const suffix of ["", "`", "``", "    ```"]) {
    assert.doesNotMatch(renderMarkdown({ text: text + suffix }), /<figure/)
  }
  assert.match(renderMarkdown({ text: text + "````  " }), /<figure class="mermaid-diagram">/)
})

test("Mermaid fences accept metadata after the language name", () => {
  const text = 'mermaid title="Login flow"\nflowchart TD\n  A --> B\n```'
  assert.match(renderMarkdown({ text: "```" + text }), /<figure class="mermaid-diagram">/)
  assert.doesNotMatch(renderMarkdown({ text: "```other-" + text }), /<figure/)
})

test("streamed Markdown images use the instance, session and part, never the source path", () => {
  const base = "/api/instances/one/sessions/s/images"
  const text = "![Herdr sidebar preview](/tmp/alice/opencode/row/sidebar"
  const messages = [{ info: { id: "m" }, parts: [{ type: "text", id: "m:0", text }] }]
  assert.doesNotMatch(renderMarkdown(messages[0].parts[0], base), /<img/)
  const [message] = applyMessagePatch(messages, { changes: [{ id: "m", append: [[0, '.png "Full size")\n\n- Details']] }] })
  const part = message.parts[0]
  const html = renderMarkdown(part, base)
  const src = html.match(/<img src="([^"]+)"/)[1]
  assert.ok(src.startsWith(`${base}/m%3A0/`))
  assert.ok(html.includes(`<a href="${src}" target="_blank" rel="noopener noreferrer"`))
  assert.ok(html.includes(`<img src="${src}" alt="Herdr sidebar preview" title="Full size" loading="lazy" decoding="async">`))
  assert.doesNotMatch(html, /\/tmp|!\[/)
  assert.match(html, /<li>Details<\/li>/)
  assert.ok(renderMarkdown(part, "/other").includes('src="/other/m%3A0/'))
  assert.equal(markdownImagePath(part, src.split("/").pop()), "/tmp/alice/opencode/row/sidebar.png")
  assert.equal(markdownImagePath(part, "unknown"), undefined)
})

test("resolving an earlier reference keeps each URL pointing to the same image", () => {
  const text = "![First][ref]\n\n![Second](second.png)"
  const before = { id: "m:0", text }
  const after = { ...before, text: text + "\n\n[ref]: first.png" }
  const [original] = imageKeys(before)
  const [first, second] = imageKeys(after)
  assert.equal(second, original)
  assert.equal(markdownImagePath(after, original), "second.png")
  assert.equal(markdownImagePath(after, first), "first.png")
  assert.equal(markdownImagePath(before, first), undefined)
})

function imageKeys(part) {
  return [...renderMarkdown(part, "/images").matchAll(/<img src="([^"]+)"/g)].map(([, src]) => src.split("/").pop())
}

test("only local image tokens get keys, including reference images and images inside links", () => {
  const part = { id: "m:2", text: [
    "`![code](code.png)` [local](other.png) ![remote](https://example.org/a.png)",
    '![A & "B"](<./some file.jpg>) [![][shot]](https://example.org/)',
    "", "[shot]: screenshots/file%20(1).webp",
  ].join("\n") }
  const html = renderMarkdown(part, "/images")
  assert.match(html, /alt="A &amp; &quot;B&quot;"/)
  assert.match(html, /alt="file \(1\).webp"/)
  assert.match(html, /\[local\]\(other\.png\)/)
  assert.doesNotMatch(html, /href="other.png"|example.org\/a.png/)
  assert.equal(html.match(/<a /g).length, 2)
  assert.equal(html.match(/<\/a>/g).length, 2)
  assert.deepEqual(imageKeys(part).map((key) => markdownImagePath(part, key)), ["./some file.jpg", "screenshots/file (1).webp"])
})

test("untrusted image destinations never become requests", () => {
  for (const url of ["https://example.org/a.png", "//example.org/a.gif", "/api/state", "file:///tmp/x.png",
    "data:image/svg+xml,bad", "javascript:alert(1)", "a.svg", "../x.png", "a/%2e%2e/x.png", "%2F%2Fhost/a.png", "bad%00.png"]) {
    const part = { id: "m:0", text: `![alt](${url})` }
    assert.equal(renderMarkdown(part, "/images"), "<p>alt</p>\n", url)
  }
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
