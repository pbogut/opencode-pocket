import markdownIt from "markdown-it/browser" with { type: "file" }
import mermaid from "mermaid/dist/mermaid.min.js" with { type: "file" }
import agentSort from "../public/agent-sort.js" with { type: "file" }
import app from "../public/app.js" with { type: "file" }
import diagramViewer from "../public/diagram-viewer.js" with { type: "file" }
import diagrams from "../public/diagrams.js" with { type: "file" }
import dictationWorklet from "../public/dictation-worklet.js" with { type: "file" }
import eventStream from "../public/event-stream.js" with { type: "file" }
import formState from "../public/form-state.js" with { type: "file" }
import hexDictation from "../public/hex-dictation.js" with { type: "file" }
import icon from "../public/icon.svg" with { type: "file" }
import index from "../public/index.html" with { type: "file" }
import manifest from "../public/manifest.webmanifest" with { type: "file" }
import markdown from "../public/markdown.js" with { type: "file" }
import mermaidWorker from "../public/mermaid-worker.js" with { type: "file" }
import messageGroups from "../public/message-groups.js" with { type: "file" }
import modelState from "../public/model-state.js" with { type: "file" }
import notificationState from "../public/notification-state.js" with { type: "file" }
import permissionState from "../public/permission-state.js" with { type: "file" }
import quickMessageState from "../public/quick-message-state.js" with { type: "file" }
import serviceWorker from "../public/sw.js" with { type: "file" }
import styles from "../public/styles.css" with { type: "file" }
import terminalState from "../public/terminal-state.js" with { type: "file" }

export const publicAssets = new Map([
  ["agent-sort.js", agentSort],
  ["app.js", app],
  ["diagram-viewer.js", diagramViewer],
  ["diagrams.js", diagrams],
  ["dictation-worklet.js", dictationWorklet],
  ["event-stream.js", eventStream],
  ["form-state.js", formState],
  ["hex-dictation.js", hexDictation],
  ["icon.svg", icon],
  ["index.html", index],
  ["manifest.webmanifest", manifest],
  ["markdown-it.mjs", markdownIt],
  ["markdown.js", markdown],
  ["mermaid.min.js", mermaid],
  ["mermaid-worker.js", mermaidWorker],
  ["message-groups.js", messageGroups],
  ["model-state.js", modelState],
  ["notification-state.js", notificationState],
  ["permission-state.js", permissionState],
  ["quick-message-state.js", quickMessageState],
  ["styles.css", styles],
  ["terminal-state.js", terminalState],
  ["sw.js", serviceWorker],
])
