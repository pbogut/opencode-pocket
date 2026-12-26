import MarkdownIt from "markdown-it/browser"

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true })
const webLink = (url) => /^(?:https?:\/\/|mailto:)/i.test(url)

function imagePath(url) {
  let path
  try { path = decodeURIComponent(url) } catch { return }
  if (!/\.(?:png|jpe?g|gif|webp)$/i.test(path)) return
  if (path.startsWith("//") || /[:\\?#\p{Cc}]/u.test(path) || path.split("/").includes("..")) return
  return path
}

// Keys must survive reordering when a later line defines an earlier image
// reference. They only select paths from this part's parsed image tokens.
function imageKey(path) {
  let hash = 2166136261
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(36)
}

// Markdown-it shares a validator for links and images. Parse all destinations
// so blocked images still show their alt text. Enforce both allowlists below
// before emitting any href or src.
markdown.validateLink = () => true
const rules = markdown.renderer.rules
const codeFence = rules.fence
rules.fence = (tokens, index, options, env, renderer) => {
  const code = codeFence(tokens, index, options, env, renderer)
  const { info, content, map, markup } = tokens[index]
  if (!/^\s*mermaid(?:\s|$)/i.test(info) || content.length > 50_000 || !content.trim()) return code
  // Markdown-it accepts EOF as a fence end. Both delimiters must be outside
  // the content, and an empty final quote marker can also occupy a line.
  if (!content.endsWith("\n") || map[1] - map[0] !== content.split("\n").length + 1) return code
  env.lines ??= env.source.split(/\r\n?|\n/)
  if (!env.lines[map[1] - 1].trimEnd().endsWith(markup)) return code
  return `<figure class="mermaid-diagram">${code}</figure>\n`
}
rules.link_open = (tokens, index, options, env, renderer) => {
  const href = tokens[index].attrGet("href")
  if (!webLink(href)) {
    env.closeLink = `](${markdown.utils.escapeHtml(href)})`
    return "["
  }
  env.closeLink = "</a>"
  tokens[index].attrSet("target", "_blank")
  tokens[index].attrSet("rel", "noopener noreferrer")
  return renderer.renderToken(tokens, index, options)
}
rules.link_close = (tokens, index, options, env) => {
  const close = env.closeLink
  env.closeLink = ""
  return close
}
rules.image = (tokens, index, options, env, renderer) => {
  const token = tokens[index]
  const path = imagePath(token.attrGet("src"))
  const alt = renderer.renderInlineAsText(token.children, options, env) || path?.split("/").pop() || "Image"
  if (!path) return markdown.utils.escapeHtml(alt)

  const key = imageKey(path)
  // Never pick one file over another on a hash collision.
  if (env.images.has(key) && env.images.get(key) !== path) env.images.set(key, undefined)
  else env.images.set(key, path)
  if (!env.base) return markdown.utils.escapeHtml(alt)
  const url = `${env.base}/${key}`
  token.attrSet("src", url)
  token.attrSet("alt", alt)
  token.attrSet("loading", "lazy")
  token.attrSet("decoding", "async")
  const image = renderer.renderToken(tokens, index, options)
  if (env.closeLink === "</a>") return image
  return `<a href="${markdown.utils.escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="image-link">${image}</a>`
}
rules.table_open = () => '<div class="table-scroll" tabindex="0" role="region" aria-label="Table"><table>'
rules.table_close = () => "</table></div>\n"

// Message patches replace changed parts, so unchanged history only needs parsing once.
const rendered = new WeakMap()

function render(part, base) {
  const cached = rendered.get(part)
  if (cached && cached.base === base) return cached
  const images = new Map()
  const html = markdown.render(part.text, { base, images, source: part.text })
  const result = { base, images, html }
  rendered.set(part, result)
  return result
}

export function renderMarkdown(part, imagesUrl) {
  return render(part, imagesUrl && part.id ? `${imagesUrl}/${encodeURIComponent(part.id)}` : "").html
}

export function markdownImagePath(part, key) {
  return render(part, "").images.get(key)
}
