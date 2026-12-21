import MarkdownIt from "markdown-it/browser"

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true })
markdown.validateLink = (url) => /^(?:https?:\/\/|mailto:)/i.test(url)

const rules = markdown.renderer.rules
rules.link_open = (tokens, index, options, env, renderer) => {
  tokens[index].attrSet("target", "_blank")
  tokens[index].attrSet("rel", "noopener noreferrer")
  return renderer.renderToken(tokens, index, options)
}
// Display alt text without sending requests to URLs from the transcript.
rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content)
rules.table_open = () => '<div class="table-scroll" tabindex="0" role="region" aria-label="Table"><table>'
rules.table_close = () => "</table></div>\n"

// Message patches replace changed parts, so unchanged history only needs parsing once.
const rendered = new WeakMap()

export function renderMarkdown(part) {
  if (!rendered.has(part)) rendered.set(part, markdown.render(part.text))
  return rendered.get(part)
}
