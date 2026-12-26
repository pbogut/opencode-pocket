import { completionId, completionTag, isVisibleSession } from "./notification-state.js"
import { normalizeAgentSort, sortAgentItems } from "./agent-sort.js"
import { openDiagram, renderDiagrams } from "./diagrams.js"
import { applyMessagePatch, applyStatePatch, createEventStream, createLatestRequest, indexSessions, sessionKey } from "./event-stream.js"
import { renderMarkdown } from "./markdown.js"
import { activitySummary, messageRows, shellInput } from "./message-groups.js"
import { composerModel, conversationUsage, isStaleObservation, latestModels, modelChoice, modelRef, reconcileSelection, supportsImages, variantOptions } from "./model-state.js"
import { normalizeQuickMessages, quickMessageModeAvailable } from "./quick-message-state.js"
import { permissionPresentation } from "./permission-state.js"
import { activeFormFields, formReply, initialFormAnswers } from "./form-state.js"
import { canRecordAudio, hexAvailable, HexRecorder } from "./hex-dictation.js"
import { connectedTerminal, isListedSession, newSessionDirectories, recentRootSessions, routeTerminal, selectionPending, serverSessionPage, terminalCards, terminalName, terminalRootId, terminalSpaces } from "./terminal-state.js"

const app = document.querySelector("#app")
const desktop = window.matchMedia("(min-width: 960px)")

const DRAFTS_KEY = "opencode-pocket-drafts-v1"
const AGENT_SORT_KEY = "opencode-pocket-agent-sort-v1"
const COLLAPSED_GROUPS_KEY = "opencode-pocket-collapsed-terminal-groups-v1"
const DRAWER_TAB_KEY = "opencode-pocket-drawer-tab-v1"
const SIDEBAR_COLLAPSED_KEY = "opencode-pocket-sidebar-collapsed-v1"
const SERVER_PREFERENCES_KEY = "opencode-pocket-servers-v1"
const MODEL_SELECTIONS_KEY = "opencode-pocket-model-selections-v1"
const QUICK_MESSAGES_KEY = "opencode-pocket-quick-messages-v1"
const TERMINAL_ICON = `<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/></svg>`
const SESSION_ICON = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 4h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H9l-6 3V7a3 3 0 0 1 3-3Z"/><path d="M8 10h8m-8 4h5"/></svg>`
const ARCHIVE_ICON = `<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8m-10 4h6"/></svg>`
const BOTTOM_THRESHOLD = 80
const DEFAULT_NOTIFICATION_PREFERENCES = { blockers: true, completed: true }
const IMAGE_MIME_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"])
const MAX_IMAGE_COUNT = 4
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_IMAGE_TOTAL_BYTES = 10 * 1024 * 1024
const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })
const savedDrafts = loadDrafts()
const savedModelSelections = loadModelSelections()
const savedQuickMessages = loadQuickMessages()
const initialRoute = routeFromHash()
const notificationRoute = new URLSearchParams(location.search).get("notification") === "1"
if (notificationRoute) history.replaceState({ instanceId: initialRoute.instanceId, terminalId: "" }, "", `${location.pathname}${location.hash}`)
const initialFollow = savedFollow(initialRoute)

const state = {
  snapshot: { instances: [], sessions: [], questions: [], permissions: [] },
  sessionsById: new Map(),
  routeInstanceId: initialRoute.instanceId,
  routeSessionId: initialRoute.sessionId,
  messages: [],
  loadingMessages: false,
  agents: [],
  agentSessionId: "",
  switchingAgentSession: "",
  composerSelection: null,
  selectedAgents: new Map(),
  selectedModels: new Map(Object.entries(savedModelSelections)),
  observedModels: new Map(),
  models: [],
  modelSessionId: "",
  loadingModelsSession: "",
  modelPickerOpen: false,
  modelQuery: "",
  changes: [],
  changesSessionId: "",
  loadingChangesSession: "",
  changesOpen: false,
  sessionsOpen: false,
  conversationActionsOpen: false,
  agentDrawerOpen: false,
  sidebarCollapsed: loadSidebarCollapsed(),
  drawerTab: loadDrawerTab() === "sessions" ? "sessions" : "",
  showArchived: false,
  sessionPages: new Map(),
  searchPages: new Map(),
  serverPreferences: loadServerPreferences(),
  creatingSession: false,
  switchingSessionId: "",
  changesTimer: null,
  diffs: new Map(),
  diffErrors: new Map(),
  loadingDiffs: new Set(),
  messageDrafts: new Map(draftEntries(savedDrafts.messages).filter(([, value]) => typeof value === "string")),
  messageAttachments: new Map(),
  loadingAttachments: new Map(),
  pendingAttachmentBytes: 0,
  sendingMessages: new Set(),
  questionAnswers: new Map(draftEntries(savedDrafts.questions).filter(([, value]) => value && typeof value === "object" && !Array.isArray(value))),
  toast: "",
  viewKey: "",
  renderedMessages: "",
  renderedAttention: "",
  renderedAgents: "",
  renderedChanges: "",
  renderedSessions: "",
  renderedAgentNavigation: "",
  renderedNotifications: "",
  renderedQuickMessages: "",
  attentionRequest: "",
  attentionCollapsed: false,
  stopConfirmation: null,
  followMessages: true,
  scrollToLatestTimer: null,
  follow: initialFollow,
  directFollowInstanceId: initialRoute.sessionId && !initialFollow ? initialRoute.instanceId : "",
  pendingTuiSelection: null,
  expandedParts: new Set(),
  expandedActivity: new Set(),
  notificationsOpen: false,
  notificationConfig: null,
  notificationSubscription: null,
  notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFERENCES },
  ntfySettings: { available: false, enabled: false, preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES } },
  notificationBusy: false,
  quickMessages: savedQuickMessages,
  quickMessageEditor: null,
  quickMessagesOpen: false,
  quickMessagesReplaceDraft: false,
  quickMessageSending: "",
  agentSort: loadAgentSort(),
  collapsedGroups: loadCollapsedGroups(),
  serverOffline: false,
  retryingServer: false,
}

function draftEntries(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : []
}

function loadDrafts() {
  try {
    const value = JSON.parse(localStorage.getItem(DRAFTS_KEY) || "{}")
    return value && typeof value === "object" && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

function persistDrafts() {
  try {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify({
      messages: Object.fromEntries(state.messageDrafts),
      questions: Object.fromEntries(state.questionAnswers),
    }))
  } catch {
    // In-memory drafts still protect input during this page session.
  }
}

function loadAgentSort() {
  try {
    return localStorage.getItem(AGENT_SORT_KEY)
  } catch {
    return null
  }
}

function loadCollapsedGroups() {
  try {
    const groups = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) || "[]")
    return new Set(Array.isArray(groups) ? groups : [])
  } catch {
    return new Set()
  }
}

function persistAgentSort() {
  try { localStorage.setItem(AGENT_SORT_KEY, state.agentSort) } catch {}
}

function loadDrawerTab() {
  try { return localStorage.getItem(DRAWER_TAB_KEY) } catch { return "" }
}

function loadSidebarCollapsed() {
  try { return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true" } catch { return false }
}

function loadServerPreferences() {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(SERVER_PREFERENCES_KEY) || "{}")))
  } catch {
    return new Map()
  }
}

function saveServerPreference(id, changes) {
  state.serverPreferences.set(id, { ...state.serverPreferences.get(id), ...changes })
  try {
    // Merge only the edited fields so another tab's saved choices survive.
    const saved = loadServerPreferences()
    saved.set(id, { ...saved.get(id), ...changes })
    localStorage.setItem(SERVER_PREFERENCES_KEY, JSON.stringify(Object.fromEntries(saved)))
  } catch {
    showToast("Server preferences could not be saved in this browser.")
  }
}

function loadModelSelections() {
  try {
    const value = JSON.parse(localStorage.getItem(MODEL_SELECTIONS_KEY) || "{}")
    return value && typeof value === "object" && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

function persistModelSelections() {
  try { localStorage.setItem(MODEL_SELECTIONS_KEY, JSON.stringify(Object.fromEntries(state.selectedModels))) } catch {}
}

function loadQuickMessages() {
  try { return normalizeQuickMessages(JSON.parse(localStorage.getItem(QUICK_MESSAGES_KEY) || "[]")) } catch { return [] }
}

function persistQuickMessages() {
  const messages = normalizeQuickMessages(state.quickMessages)
  if (messages.length !== state.quickMessages.length) return false
  try {
    localStorage.setItem(QUICK_MESSAGES_KEY, JSON.stringify(messages))
    state.quickMessages = messages
    return true
  } catch {
    return false
  }
}

function decodeRoutePart(value) {
  try { return decodeURIComponent(value) } catch { return "" }
}

function routeFromHash() {
  const conversation = location.hash.match(/^#\/instance\/([^/]+)\/session\/([^/]+)$/)
  if (conversation) return { instanceId: decodeRoutePart(conversation[1]), sessionId: decodeRoutePart(conversation[2]) }
  return { instanceId: "", sessionId: "" }
}

function scopedKey(...parts) {
  return JSON.stringify(parts)
}

function conversationKey(instanceId = state.routeInstanceId, sessionId = state.routeSessionId) {
  return instanceId && sessionId ? sessionKey(instanceId, sessionId) : ""
}

function routeMatches(instanceId, sessionId = state.routeSessionId) {
  return state.routeInstanceId === instanceId && state.routeSessionId === sessionId
}

function sessionApiPath(instanceId, sessionId, suffix) {
  return `/api/instances/${encodeURIComponent(instanceId)}/sessions/${encodeURIComponent(sessionId)}/${suffix}`
}

function routeHash(instanceId = "", sessionId = "") {
  if (!instanceId) return "#/"
  const instance = `#/instance/${encodeURIComponent(instanceId)}`
  return sessionId ? `${instance}/session/${encodeURIComponent(sessionId)}` : instance
}

function savedFollow(route) {
  return history.state?.instanceId === route.instanceId ? history.state : null
}

function followTerminal(instanceId, terminalId, pending = null) {
  state.follow = instanceId ? { instanceId, terminalId: terminalId || "" } : null
  state.directFollowInstanceId = ""
  state.pendingTuiSelection = pending
}

function navigationGuard() {
  const hash = location.hash
  const follow = state.follow
  return () => location.hash === hash && state.follow === follow
}

function navigateTo(instanceId = "", sessionId = "") {
  const route = routeFromHash()
  const changed = route.instanceId !== instanceId || route.sessionId !== sessionId
  if (changed) location.hash = routeHash(instanceId, sessionId)
  // Two terminals can have the same conversation URL, even when one is in a child.
  const follow = state.follow?.instanceId === instanceId ? state.follow : null
  if (history.state?.terminalId !== follow?.terminalId) history.replaceState(follow, "")
  return changed
}

function esc(value = "") {
  return String(value).replace(/[&<>'"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[ch])
}

function titleCase(value = "") {
  const text = String(value)
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function prettyTime(value) {
  if (!value) return ""
  const ms = value > 10_000_000_000 ? value : value * 1000
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ""
  const diff = Date.now() - d.getTime()
  if (diff < 60_000) return "now"
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return d.toLocaleDateString(navigator.languages)
}

function titleFor(session) {
  return session?.title || session?.slug || session?.id?.slice(0, 12) || "Session"
}

function sessionSubtitle(session, detail, archived = false) {
  const time = archived ? `Archived ${prettyTime(session.time.archived)}` : prettyTime(session?.time?.updated || session?.time?.created)
  return [time, detail].filter(Boolean).join(" · ")
}

function statusFor(session) {
  if (session.attention || pendingQuestion(session.instanceId, session.id) || pendingPermission(session.instanceId, session.id)) {
    return { label: "blocked", className: "attention" }
  }
  const type = session.status?.type || "idle"
  return { label: type === "busy" ? "working" : type, className: type }
}

function instanceFor(id) {
  return state.snapshot.instances.find((item) => item.id === id)
}

function sessionFor(instanceId, sessionId) {
  return state.sessionsById.get(sessionKey(instanceId, sessionId))
}

function requestSessionId(request) {
  return request?.sessionID || request?.sessionId || ""
}

function sessionContains(instanceId, ancestorId, sessionId) {
  const seen = new Set()
  let currentId = sessionId
  while (currentId && !seen.has(currentId)) {
    if (currentId === ancestorId) return true
    seen.add(currentId)
    const session = sessionFor(instanceId, currentId)
    currentId = session?.parentID || session?.parentId || ""
  }
  return false
}

function connectedTui(instance) {
  if (!instance || state.routeInstanceId !== instance.id) return null
  if (!state.follow && state.directFollowInstanceId !== instance.id) return null
  return routeTerminal(instance, state.follow, state.routeSessionId, state.sessionsById)
}

function isSessionInTui(instance, sessionId) {
  const tui = connectedTui(instance)
  return tui?.route === "session" && tui.sessionId === sessionId
}

function reconcileTuiRoute() {
  if (state.directFollowInstanceId && state.routeInstanceId === state.directFollowInstanceId && state.routeSessionId) {
    const terminal = connectedTui(instanceFor(state.directFollowInstanceId))
    if (terminal) followTerminal(state.directFollowInstanceId, terminal.instanceNonce)
  }

  const instanceId = state.follow?.instanceId
  const instance = instanceFor(instanceId)
  const tui = connectedTui(instance)
  const pending = state.pendingTuiSelection
  if (!instanceId || !tui) {
    if (pending?.instanceId === instanceId) state.pendingTuiSelection = null
    return false
  }

  if (pending?.instanceId === instanceId) {
    if (selectionPending(tui, pending)) return false
    state.pendingTuiSelection = null
  }

  if (tui.route !== "session") return navigateTo()
  const rootId = terminalRootId(tui, state.sessionsById, instanceId)
  return rootId ? navigateTo(instanceId, rootId) : false
}

function applySnapshot(snapshot, incremental = false) {
  state.serverOffline = false
  for (const session of snapshot.sessions || []) {
    const previous = sessionFor(session.instanceId, session.id)
    if (session.agent && session.agent !== previous?.agent) state.selectedAgents.set(conversationKey(session.instanceId, session.id), session.agent)
  }
  if (incremental) state.snapshot = applyStatePatch(state.snapshot, state.sessionsById, snapshot)
  else {
    state.sessionsById = indexSessions(snapshot.sessions)
    state.snapshot = snapshot
  }
  const navigated = reconcileTuiRoute()
  if (!navigated) {
    syncConversation()
    render()
    const form = app.querySelector("[data-create-dialog][open] form")
    if (form && !form.dataset.terminalId) updateDirectoryChoices(form, false)
  }
  return navigated
}

function pendingQuestion(instanceId, sessionId) {
  return state.snapshot.questions.find((item) => item.instanceId === instanceId && sessionContains(instanceId, sessionId, requestSessionId(item)))
}

function pendingPermission(instanceId, sessionId) {
  return state.snapshot.permissions.find((item) => item.instanceId === instanceId && sessionContains(instanceId, sessionId, requestSessionId(item)))
}

function setServerOffline() {
  state.serverOffline = true
  state.toast = ""
  clearTimeout(showToast.timer)
  render()
}

async function api(path, options = {}) {
  let response
  try {
    response = await fetch(path, {
      ...options,
      headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
    })
  } catch (error) {
    if (error?.name === "AbortError" || options.signal?.aborted) throw error
    setServerOffline()
    throw new Error("Server is currently offline")
  }
  if ([502, 503, 504].includes(response.status)) {
    if (!options.signal?.aborted) setServerOffline()
    throw new Error("Server is currently offline")
  }
  const text = await response.text()
  let data = null
  if (text) { try { data = JSON.parse(text) } catch { data = text } }
  if (!response.ok) throw new Error(data?.error || `${response.status} ${response.statusText}`)
  return data
}

function acknowledgeVisibleCompletion(instanceId = state.routeInstanceId, sessionId = state.routeSessionId, completedAt) {
  if (!isVisibleSession(document.visibilityState, state.routeInstanceId, state.routeSessionId, instanceId, sessionId)) return
  const tag = completionTag(instanceId, sessionId)
  const worker = "serviceWorker" in navigator ? navigator.serviceWorker.ready : null
  if ("serviceWorker" in navigator) {
    worker.then(async (registration) => {
      const notifications = await registration.getNotifications?.({ tag }) || []
      for (const notification of notifications) notification.close()
      registration.active?.postMessage({
        type: "clear-completion",
        instanceId,
        sessionId,
        tag,
        completionId: completionId(instanceId, sessionId, completedAt),
      })
    }).catch(() => {})
  }
  api("/api/notifications/completed", {
    method: "PUT",
    body: JSON.stringify({ instanceId, sessionId }),
  }).then((result) => worker?.then((registration) => {
    registration.active?.postMessage({
      type: "clear-completion",
      instanceId,
      sessionId,
      tag,
      acknowledgedAt: result.acknowledgedAt,
    })
  })).catch(() => {})
}

function showToast(text) {
  if (state.serverOffline) return
  state.toast = text
  render()
  clearTimeout(showToast.timer)
  showToast.timer = setTimeout(() => { state.toast = ""; render() }, 2600)
}

const snapshotRequests = createLatestRequest((signal, path, options = {}) => api(path, { ...options, signal }))

async function loadSnapshot(path, options) {
  const snapshot = await snapshotRequests.run(path, options)
  return snapshot === undefined ? undefined : applySnapshot(snapshot)
}

async function loadState() {
  try {
    return await loadSnapshot("/api/state")
  } catch (error) {
    if (error?.name === "AbortError") return undefined
    setServerOffline()
    return undefined
  }
}

let conversationRequestGeneration = 0
let conversationRequestController = new AbortController()
let changeRequestController = new AbortController()
let streamId = ""
let watchedConversation = ""
let subscriptionRetry

function conversationRequest() {
  return { generation: conversationRequestGeneration, signal: conversationRequestController.signal }
}

function currentConversationRequest(generation) {
  return generation === conversationRequestGeneration
}

function resetConversationRequests() {
  conversationRequestGeneration += 1
  conversationRequestController.abort()
  conversationRequestController = new AbortController()
  clearTimeout(subscriptionRetry)
  state.loadingMessages = false
  state.loadingModelsSession = ""
  resetChangeRequests()
}

function resetChangeRequests() {
  changeRequestController.abort()
  changeRequestController = new AbortController()
  state.loadingChangesSession = ""
  state.diffs.clear()
  state.diffErrors.clear()
  state.loadingDiffs.clear()
  clearTimeout(state.changesTimer)
  state.changesTimer = null
}

function syncConversation() {
  const instanceId = state.routeInstanceId
  const sessionId = state.routeSessionId
  const key = sessionFor(instanceId, sessionId) ? conversationKey() : ""
  if (!streamId || watchedConversation === key || document.visibilityState !== "visible") return
  resetConversationRequests()
  watchedConversation = key
  const { generation, signal } = conversationRequest()
  const path = `/api/events/${encodeURIComponent(streamId)}/conversation`
  const body = JSON.stringify({ generation, instanceId: key ? instanceId : "", sessionId: key ? sessionId : "" })
  async function subscribe() {
    try {
      const response = await fetch(path, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body,
        signal: AbortSignal.any?.([signal, AbortSignal.timeout(10000)]) ?? signal,
      })
      if (!response.ok) throw new Error("Subscription failed")
    } catch {
      if (!signal.aborted) subscriptionRetry = setTimeout(subscribe, 2000)
    }
  }
  void subscribe()
  if (!key) return
  state.loadingMessages = true
  void loadModels()
  void loadChanges()
}

function receiveMessages(event) {
  const data = JSON.parse(event.data)
  if (!watchedConversation || !currentConversationRequest(data.generation)) return
  if (event.type === "message-error") return showToast("Could not load messages. Retrying…")
  if (event.type === "changes-invalidated") return scheduleChangesRefresh()
  if (event.type === "messages") {
    state.messages = data.messages
    state.loadingMessages = false
    void loadAgents()
  } else {
    state.messages = applyMessagePatch(state.messages, data)
    if (appendMessageText(data)) return
  }
  if (data.messages || data.changes?.some((change) => change.info)) {
    reconcileMessageModels(state.routeInstanceId, state.routeSessionId, state.messages)
  }
  render()
  if (data.messages) loadExpandedDiffs()
}

function modelSelectionKey(instanceId, sessionId, agent) {
  return scopedKey(instanceId, sessionId, agent)
}

function reconcileObservedModel(instanceId, sessionId, agent, observed) {
  const key = modelSelectionKey(instanceId, sessionId, agent)
  const selected = state.selectedModels.get(key)
  const previousObserved = state.observedModels.get(key) || (selected?.local && selected.observedMessageId ? {
    messageId: selected.observedMessageId,
    created: Number(selected.observedCreated || observed.created),
  } : null)
  if (isStaleObservation(observed, previousObserved)) return
  const next = reconcileSelection(selected, observed, previousObserved)
  state.observedModels.set(key, observed)
  if (next) state.selectedModels.set(key, next)
}

function reconcileMessageModels(instanceId, sessionId, messages) {
  for (const [agent, observed] of latestModels(messages)) reconcileObservedModel(instanceId, sessionId, agent, observed)
  persistModelSelections()
}

function agentFromMessages() {
  for (let index = state.messages.length - 1; index >= 0; index -= 1) {
    const info = state.messages[index]?.info || state.messages[index]
    const agent = info?.agent || info?.mode
    if (agent) return agent
  }
  return ""
}

async function loadAgents() {
  const iid = state.routeInstanceId
  const sid = state.routeSessionId
  const key = conversationKey(iid, sid)
  const request = conversationRequest()
  if (!key) return
  try {
    const agents = await api(sessionApiPath(iid, sid, "agents"), { signal: request.signal })
    if (!currentConversationRequest(request.generation) || !routeMatches(iid, sid)) return
    state.agents = Array.isArray(agents) ? agents : []
    state.agentSessionId = key
    const available = new Set(state.agents.map((agent) => agent.name))
    const remembered = state.selectedAgents.get(key)
    const inferred = sessionFor(iid, sid)?.agent || agentFromMessages()
    const selected = available.has(remembered) ? remembered : available.has(inferred) ? inferred : state.agents[0]?.name
    if (selected) state.selectedAgents.set(key, selected)
    state.renderedAgents = ""
    render()
  } catch (error) {
    if (error?.name !== "AbortError" && currentConversationRequest(request.generation) && routeMatches(iid, sid)) showToast(error.message)
  }
}

async function loadModels() {
  const iid = state.routeInstanceId
  const sid = state.routeSessionId
  const key = conversationKey(iid, sid)
  const request = conversationRequest()
  if (!key || state.loadingModelsSession === key) return
  state.loadingModelsSession = key
  try {
    const models = await api(sessionApiPath(iid, sid, "models"), { signal: request.signal })
    if (!currentConversationRequest(request.generation) || !routeMatches(iid, sid)) return
    state.models = Array.isArray(models) ? models.map((model) => ({ ...model, variants: variantOptions(model) })) : []
    state.modelSessionId = key
    render()
  } catch (error) {
    if (error?.name !== "AbortError" && currentConversationRequest(request.generation) && routeMatches(iid, sid)) showToast(error.message)
  } finally {
    if (currentConversationRequest(request.generation) && state.loadingModelsSession === key) state.loadingModelsSession = ""
  }
}

async function loadChanges({ quiet = false } = {}) {
  const iid = state.routeInstanceId
  const sid = state.routeSessionId
  const key = conversationKey(iid, sid)
  const { signal } = changeRequestController
  if (!key || state.loadingChangesSession === key) return
  state.loadingChangesSession = key
  if (!quiet) render()
  try {
    const changes = await api(sessionApiPath(iid, sid, "changes"), { signal })
    if (signal.aborted) return
    state.changes = Array.isArray(changes) ? changes : []
    state.changesSessionId = key
    state.renderedChanges = ""
  } catch (error) {
    if (!signal.aborted) showToast(error.message)
  } finally {
    if (!signal.aborted) {
      state.loadingChangesSession = ""
      render()
      loadExpandedDiffs()
    }
  }
}

async function loadDiff(messageId) {
  const iid = state.routeInstanceId
  const sid = state.routeSessionId
  const key = scopedKey(iid, sid, messageId)
  const { signal } = changeRequestController
  if (!iid || !sid || !messageId || state.diffs.has(key) || state.loadingDiffs.has(key)) return
  state.loadingDiffs.add(key)
  state.diffErrors.delete(key)
  render()
  try {
    const diff = await api(`${sessionApiPath(iid, sid, "diff")}?messageId=${encodeURIComponent(messageId)}`, { signal })
    if (!signal.aborted) state.diffs.set(key, Array.isArray(diff) ? diff : [])
  } catch (error) {
    if (!signal.aborted) state.diffErrors.set(key, error.message)
  } finally {
    if (!signal.aborted) {
      state.loadingDiffs.delete(key)
      render()
    }
  }
}

function loadExpandedDiffs() {
  for (const details of app.querySelectorAll("details[open][data-diff-message]")) loadDiff(details.dataset.diffMessage)
}

function scheduleChangesRefresh() {
  resetChangeRequests()
  state.changesTimer = setTimeout(() => loadChanges({ quiet: true }), 220)
}

function durationLabel(time) {
  if (!Number.isFinite(time?.start) || !Number.isFinite(time?.end)) return ""
  const milliseconds = Math.max(0, time.end - time.start)
  if (milliseconds < 1000) return `${Math.round(milliseconds)}ms`
  if (milliseconds < 10_000) return `${(milliseconds / 1000).toFixed(1)}s`
  if (milliseconds < 60_000) return `${Math.round(milliseconds / 1000)}s`
  return `${Math.floor(milliseconds / 60_000)}m ${Math.round((milliseconds % 60_000) / 1000)}s`
}

function partKey(message, part, index) {
  const id = part.id || part.callID || `${message?.info?.id || message?.id || "message"}:${index}`
  if (part.type === "patch") return scopedKey(state.routeInstanceId, state.routeSessionId, "patch", id)
  return scopedKey(state.routeInstanceId, state.routeSessionId, id)
}

function detailText(value) {
  if (typeof value === "string") return value
  try { return JSON.stringify(value, null, 2) } catch { return String(value ?? "") }
}

function renderReasoning(message, part, index) {
  const key = partKey(message, part, index)
  if (!Number.isFinite(part.time?.end)) return `<div class="thought-line thinking" data-part-key="${esc(key)}">Thinking</div>`
  const text = typeof part.text === "string" ? part.text.trim() : ""
  const firstLine = text.split("\n").find((line) => line.trim())?.trim() || "Completed"
  const duration = durationLabel(part.time)
  const summary = `<span class="thought-summary"><strong>Thought:</strong> ${esc(firstLine)}</span>${duration ? `<span class="part-duration">${duration}</span>` : ""}`
  if (!text.includes("\n") && text.length <= 120) return `<div class="thought-line" data-part-key="${esc(key)}">${summary}</div>`
  return `<details class="thought-block" data-part-key="${esc(key)}" ${state.expandedParts.has(key) ? "open" : ""}>
    <summary>${summary}</summary>
    <div class="thought-detail">${esc(text)}</div>
  </details>`
}

function renderTool(message, part, index) {
  const toolState = part.state || {}
  const status = toolState.status || "pending"
  const input = toolState.input && typeof toolState.input === "object" ? toolState.input : {}
  const toolName = part.tool || part.name || "tool"
  const shell = shellInput(toolName, input)
  const isTask = toolName === "task"
  const command = shell?.command || ""
  const firstCommandLine = command.split("\n")[0]
  const title = isTask
    ? input.description || toolState.title || "Subagent task"
    : firstCommandLine ? `$ ${firstCommandLine}` : toolState.title || input.path || input.filePath || toolName
  const duration = durationLabel(toolState.time)
  const key = partKey(message, part, index)
  const inputText = isTask ? input.prompt || "" : command || (Object.keys(input).length ? detailText(input) : "")
  const inputLabel = isTask ? "Prompt" : command ? "Command" : "Input"
  const output = toolState.output ?? toolState.error ?? ""
  const outputLabel = toolState.error ? "Error" : "Output"
  const body = `${inputText ? `<div class="tool-detail-label">${inputLabel}</div><pre class="tool-detail">${esc(command ? `$ ${inputText}` : inputText)}</pre>` : ""}
    ${shell?.options ? `<div class="tool-detail-label">Options</div><pre class="tool-detail">${esc(detailText(shell.options))}</pre>` : ""}
    ${output ? `<div class="tool-detail-label">${outputLabel}</div><pre class="tool-detail ${toolState.error ? "error" : ""}">${esc(detailText(output))}</pre>` : `<div class="tool-empty">${status === "running" ? "Running…" : "No output"}</div>`}`
  return `<details class="tool-block ${esc(status)}" data-part-key="${esc(key)}" ${state.expandedParts.has(key) ? "open" : ""}>
    <summary>
      <span class="tool-summary"><span class="tool-name">${esc(toolName)}</span><span class="tool-title">${esc(title)}</span></span>
      <span class="tool-meta"><span class="tool-status">${esc(status)}</span>${duration ? `<span class="part-duration">${duration}</span>` : ""}</span>
    </summary>
    <div class="tool-body">${body}</div>
  </details>`
}

function diffLineClass(line) {
  if (line.startsWith("@@")) return "hunk"
  if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("---") || line.startsWith("+++")) return "header"
  if (line.startsWith("+")) return "addition"
  if (line.startsWith("-")) return "deletion"
  return "context"
}

function renderPatchLines(patch) {
  return String(patch || "").split("\n").map((line) => `<span class="diff-line ${diffLineClass(line)}">${esc(line || " ")}</span>`).join("")
}

function renderDiffFiles(messageId) {
  const diffKey = scopedKey(state.routeInstanceId, state.routeSessionId, messageId)
  if (state.loadingDiffs.has(diffKey)) return `<div class="diff-loading">Loading patch…</div>`
  if (state.diffErrors.has(diffKey)) return `<div class="diff-error">${esc(state.diffErrors.get(diffKey))}</div>`
  if (!state.diffs.has(diffKey)) return `<div class="diff-loading">Expand to load patch.</div>`
  const files = state.diffs.get(diffKey)
  if (!files.length) return `<div class="diff-loading">No diff is available for this turn.</div>`
  return `<div class="diff-files">${files.map((file) => {
    const path = file.file || "Changed file"
    const key = scopedKey(state.routeInstanceId, state.routeSessionId, "diff-file", messageId, path)
    const status = { added: "A", deleted: "D", modified: "M" }[file.status] || "M"
    return `<details class="diff-file ${esc(file.status)}" data-part-key="${esc(key)}" ${state.expandedParts.has(key) ? "open" : ""}>
      <summary>
        <span class="diff-file-main"><span class="diff-status">${status}</span><span class="diff-path">${esc(path)}</span></span>
        <span class="diff-counts"><span>+${Number(file.additions || 0)}</span><span>−${Number(file.deletions || 0)}</span></span>
      </summary>
      <pre class="diff-patch"><code>${renderPatchLines(file.patch)}</code></pre>
    </details>`
  }).join("")}</div>`
}

function renderPatchPart(message, part, index) {
  const info = message?.info || message
  const messageId = info?.parentID || ""
  const key = partKey(message, part, index)
  const files = [...new Set(Array.isArray(part.files) ? part.files : [])]
  return `<details class="diff-block" data-part-key="${esc(key)}" ${messageId ? `data-diff-message="${esc(messageId)}"` : ""} ${state.expandedParts.has(key) ? "open" : ""}>
    <summary>
      <span class="diff-summary"><strong>Changes</strong><span>${files.length} ${files.length === 1 ? "file" : "files"}</span></span>
    </summary>
    <div class="diff-body">${messageId ? renderDiffFiles(messageId) : `<div class="diff-error">The turn ID is unavailable.</div>`}</div>
  </details>`
}

function renderFilePart(part) {
  const mime = typeof part.mime === "string" ? part.mime : ""
  const filename = typeof part.filename === "string" ? part.filename : "Attached image"
  const url = typeof part.url === "string" ? part.url : ""
  if (!IMAGE_MIME_TYPES.has(mime) || !url.startsWith(`data:${mime};base64,`)) return ""
  return `<figure class="message-image"><img src="${esc(url)}" alt="${esc(filename)}" loading="lazy" decoding="async"><figcaption>${esc(filename)}</figcaption></figure>`
}

function renderReply(part) {
  return renderMarkdown(part, sessionApiPath(state.routeInstanceId, state.routeSessionId, "images"))
}

app.addEventListener("error", ({ target }) => {
  if (!target.matches(".markdown img")) return
  const diagram = target.closest(".diagram-preview")
  if (diagram) return diagram.remove()
  const preview = target.closest(".image-link") || target
  preview.replaceWith(document.createTextNode(target.alt))
}, true)

app.addEventListener("load", ({ target }) => {
  if (!target.matches(".markdown img, .message-image img")) return
  // An image inside an explicit Markdown link keeps its original destination.
  const link = target.closest("a:not(.image-link)")
  if (link) {
    const full = document.createElement("a")
    full.href = target.src
    full.target = "_blank"
    full.rel = "noopener noreferrer"
    full.textContent = "Full size"
    link.after(" ", full)
  }
  if (state.followMessages) scrollToLatest()
  else updateScrollToLatestButton()
}, true)

function diffTotals(files) {
  return (Array.isArray(files) ? files : []).reduce((totals, file) => ({
    additions: totals.additions + Number(file.additions || 0),
    deletions: totals.deletions + Number(file.deletions || 0),
  }), { additions: 0, deletions: 0 })
}

function renderChangeTurn(change) {
  const key = scopedKey(state.routeInstanceId, state.routeSessionId, "change-turn", change.messageId)
  const files = state.diffs.get(scopedKey(state.routeInstanceId, state.routeSessionId, change.messageId))
  const totals = diffTotals(files)
  const counts = files ? `<span class="diff-counts"><span>+${totals.additions}</span><span>−${totals.deletions}</span></span>` : ""
  return `<details class="change-turn" data-part-key="${esc(key)}" data-diff-message="${esc(change.messageId)}" ${state.expandedParts.has(key) ? "open" : ""}>
    <summary>
      <span class="change-turn-main"><strong>${esc(change.title || "Changed files")}</strong><small>${change.files?.length || 0} ${(change.files?.length || 0) === 1 ? "file" : "files"}${change.time ? ` · ${esc(prettyTime(change.time))}` : ""}</small></span>
      ${counts}
    </summary>
    <div class="change-turn-body">${renderDiffFiles(change.messageId)}</div>
  </details>`
}

function renderChangesDrawer() {
  if (state.loadingChangesSession === conversationKey() && !state.changes.length) return `<div class="changes-empty">Loading change history…</div>`
  if (!state.changes.length) return `<div class="changes-empty">No file changes in this session.</div>`
  return `<div class="change-turns">${[...state.changes].reverse().map(renderChangeTurn).join("")}</div>`
}

// Keep a reader's place in wide tables and code when more text arrives.
function replaceMessageHtml(container, html) {
  const blocks = ".table-scroll, pre"
  const saved = new Map()
  const parts = () => container.matches(".markdown") ? [container] : container.querySelectorAll(".markdown")
  for (const part of parts()) {
    const positions = Array.from(part.querySelectorAll(blocks), (block) => block.scrollLeft)
    const diagrams = part.querySelectorAll(".mermaid-diagram")
    if (positions.some(Boolean) || diagrams.length) saved.set(part.dataset.textPart, { positions, diagrams })
  }
  container.innerHTML = html
  for (const part of parts()) {
    const { positions, diagrams } = saved.get(part.dataset.textPart) || {}
    renderDiagrams(part, diagrams)
    if (positions) part.querySelectorAll(blocks).forEach((block, i) => { if (positions[i]) block.scrollLeft = positions[i] })
  }
}

// A token burst shouldn't rebuild earlier messages, images and expanded tools.
function appendMessageText(patch) {
  if (patch.order || !patch.changes?.every((row) => row.append && !row.info && !row.parts && row.length === undefined)) return false
  for (const change of patch.changes) {
    const message = state.messages.find((item) => item.info.id === change.id)
    for (const [index, text] of change.append) {
      const part = message.parts[index]
      if (part.type === "reasoning" && !Number.isFinite(part.time?.end)) continue
      if (!part.id) return false
      const node = app.querySelector(`[data-text-part="${CSS.escape(part.id)}"]`)
      if (!node) return false
      if (node.matches(".markdown")) replaceMessageHtml(node, renderReply(part))
      else node.append(text)
      state.renderedMessages = ""
    }
  }
  if (state.followMessages) scrollToLatest()
  return true
}

function renderMessagePart({ message, part, index }) {
  if (part?.type === "text" && typeof part.text === "string") {
    // Only assistant content has part IDs. Notices and errors share the assistant role.
    if (message.info.role === "assistant" && part.id) {
      return `<div class="message-text markdown" data-text-part="${esc(part.id)}">${renderReply(part)}</div>`
    }
    return `<div class="message-text" data-text-part="${esc(part.id)}">${esc(part.text)}</div>`
  }
  if (part?.type === "reasoning") return renderReasoning(message, part, index)
  if (part?.type === "tool") return renderTool(message, part, index)
  if (part?.type === "patch") return renderPatchPart(message, part, index)
  if (part?.type === "file") return renderFilePart(part)
  return ""
}

function renderMessageRole(info) {
  const role = info.role || "assistant"
  const mode = info.agent || info.mode || ""
  const model = role === "assistant" ? info.modelID || info.model?.modelID || "" : ""
  const provider = role === "assistant" ? info.providerID || info.model?.providerID || "" : ""
  const ref = model ? modelRef(info) : null
  const variant = ref?.variant || (ref && catalogModel(ref)?.variants.length ? "default" : "")
  return `<div class="message-role" data-mode="${esc(mode)}">
    <span class="message-role-name">${esc(titleCase(role))}</span>
    ${mode ? `<span class="message-separator">·</span><span class="message-mode">${esc(titleCase(mode))}</span>` : ""}
    ${model ? `<span class="message-separator">·</span><span class="message-model">${esc(model)}</span>` : ""}
    ${variant ? `<span class="message-separator">·</span><span class="message-variant" title="Thinking effort">${esc(variant)}</span>` : ""}
    ${provider ? `<span class="message-separator">·</span><span class="message-provider">${esc(provider)}</span>` : ""}
  </div>`
}

function renderActivity(items, previousRole = "") {
  const { completed, active } = activitySummary(items)
  const more = active.length > 1 ? ` +${active.length - 1} more` : ""
  const live = active.length ? `<span class="activity-live"><span class="activity-ring" role="img" aria-label="In progress"></span>${esc(active.at(-1))}${more}</span>` : ""
  const open = items.some(({ message, part, index }) => state.expandedActivity.has(partKey(message, part, index)))
  const body = items.map((item, index) => {
    if (item.message === items[index - 1]?.message) return renderMessagePart(item)
    const role = renderMessageRole(item.message.info || item.message)
    const header = role === previousRole ? "" : role
    previousRole = role
    return header + renderMessagePart(item)
  }).join("")
  return `<details class="activity-group" ${open ? "open" : ""}>
    <summary><span>${completed}${completed && live ? ", " : ""}${live}</span></summary>
    <div class="message-parts">${body}</div>
  </details>`
}

function renderMessages() {
  if (state.loadingMessages && !state.messages.length) return `<div class="empty">Loading conversation…</div>`
  if (!state.messages.length) return `<div class="empty">No messages yet.</div>`
  return `<div class="messages">${messageRows(state.messages).map(({ info, blocks }) => {
    if (blocks.length === 1 && blocks[0].activity) return renderActivity(blocks[0].activity)
    const role = info.role || "assistant"
    const mode = info.agent || info.mode
    const metadata = renderMessageRole(info)
    const parts = blocks.map((block) => block.activity ? renderActivity(block.activity, metadata) : renderMessagePart(block)).join("")
    if (!parts) return ""
    return `<article class="message ${esc(role)}" data-mode="${esc(mode)}">
      ${metadata}
      <div class="message-parts">${parts}</div>
    </article>`
  }).join("")}</div>`
}

function isNearBottom() {
  const remaining = document.documentElement.scrollHeight - window.innerHeight - window.scrollY
  return remaining <= BOTTOM_THRESHOLD
}

let lastScrollY = 0
let latestScrollFrame = 0

function scrollToLatest() {
  if (latestScrollFrame) return
  // The pending scroll supersedes any smooth jump to the old bottom.
  cancelJumpToLatest()
  const sessionKey = conversationKey()
  latestScrollFrame = requestAnimationFrame(() => {
    latestScrollFrame = 0
    if (state.followMessages && conversationKey() === sessionKey) {
      window.scrollTo(0, document.documentElement.scrollHeight)
      lastScrollY = window.scrollY
    }
  })
}

function updateScrollToLatestButton() {
  const button = app.querySelector("[data-scroll-latest]")
  if (!button) return
  button.hidden = state.followMessages || isNearBottom()
}

function cancelJumpToLatest() {
  clearTimeout(state.scrollToLatestTimer)
  state.scrollToLatestTimer = null
}

function scheduleJumpToLatestFinish(delay = 120) {
  clearTimeout(state.scrollToLatestTimer)
  state.scrollToLatestTimer = setTimeout(() => {
    state.scrollToLatestTimer = null
    state.followMessages = isNearBottom()
    updateScrollToLatestButton()
  }, delay)
}

function jumpToLatest() {
  state.followMessages = true
  updateScrollToLatestButton()
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: reducedMotion ? "auto" : "smooth" })
  lastScrollY = window.scrollY
  if (!reducedMotion) scheduleJumpToLatestFinish(1_000)
}

function questionId(q) { return q?.id || q?.requestID || q?.requestId || "" }
function permissionId(p) { return p?.id || p?.requestID || p?.requestId || p?.permissionID || "" }

function renderQuestionCard(request) {
  if (!request) return ""
  const rid = questionId(request)
  const key = scopedKey(request.instanceId, rid)
  const answers = initialFormAnswers(request, state.questionAnswers.get(key))
  state.questionAnswers.set(key, answers)

  return `<section class="attention-card" data-question-id="${esc(rid)}" data-question-key="${esc(key)}">
    <div class="attention-title">${esc(request.title || "OpenCode needs your answer")}</div>
    ${activeFormFields(request, answers).filter((field) => !field.hidden).map((field) => {
      const value = answers[field.key]
      const selected = Array.isArray(value) ? value : [value]
      const options = field.type === "boolean" ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] : field.options || []
      const custom = selected.find((item) => typeof item === "string" && !options.some((option) => option.value === item)) || ""
      const numeric = field.type === "number" || field.type === "integer"
      const inputType = numeric ? "number" : { email: "email", uri: "url", date: "date", "date-time": "datetime-local" }[field.format] || "text"
      let externalUrl = ""
      try { const url = new URL(field.url); if (["https:", "http:"].includes(url.protocol)) externalUrl = url.href } catch {}
      return `<div class="question" data-field-key="${esc(field.key)}" data-field-type="${esc(field.type)}">
        <h3>${esc(field.title || field.key)}${field.required ? " *" : ""}</h3>
        ${field.description ? `<p>${esc(field.description)}</p>` : ""}
        ${field.type === "external" ? externalUrl ? `<a class="button" href="${esc(externalUrl)}" target="_blank" rel="noopener noreferrer">Open link</a>` : "" : `
        <div class="options">${options.map((option) => {
          const chosen = selected.some((item) => String(item) === option.value)
          return `<button class="option ${chosen ? "selected" : ""}" data-answer-option="${esc(option.value)}" data-multiple="${field.type === "multiselect"}">
            ${esc(option.label)}${option.description ? `<small>${esc(option.description)}</small>` : ""}
          </button>`
        }).join("")}</div>
        ${field.type !== "boolean" && (!options.length || field.custom === true) ? `<input class="custom-answer" data-custom-answer type="${inputType}" ${numeric ? `step="${field.type === "integer" ? "1" : "any"}"` : ""} placeholder="${esc(field.placeholder || (options.length ? "Other answer…" : "Your answer…"))}" value="${esc(options.length ? custom : value ?? "")}">` : ""}`}
      </div>`
    }).join("")}
    <div class="actions">
      <button class="button primary" data-submit-question>Send answer</button>
      <button class="button" data-reject-question>Reject</button>
    </div>
  </section>`
}

function renderPermissionCard(permission) {
  if (!permission) return ""
  const presentation = permissionPresentation(permission)
  const metadata = permission.metadata && Object.keys(permission.metadata).length ? JSON.stringify(permission.metadata, null, 2) : ""
  return `<section class="attention-card" data-permission-id="${esc(permissionId(permission))}">
    <div class="attention-title">Permission requested</div>
    <h3>${esc(presentation.title)}</h3>
    <p class="permission-description">${esc(presentation.description)}</p>
    ${presentation.targets.length ? `<div class="permission-field"><span>${esc(presentation.targetLabel)}</span><div class="permission-code">${esc(presentation.targets.join("\n"))}</div></div>` : ""}
    ${presentation.always.length ? `<div class="permission-field"><span>Always allow would cover</span><div class="permission-code">${esc(presentation.always.join("\n"))}</div></div>` : ""}
    ${metadata ? `<details><summary class="meta">Details</summary><div class="permission-code">${esc(metadata)}</div></details>` : ""}
    <div class="actions">
      <button class="button primary" data-permission-response="once">Allow once</button>
      <button class="button" data-permission-response="always">Always allow</button>
      <button class="button danger" data-permission-response="reject">Reject</button>
    </div>
  </section>`
}

function projectLabel(instance) {
  const project = instance?.project
  if (typeof project === "string") return project
  return project?.name || instance?.path?.directory || project?.directory || project?.worktree || project?.id || ""
}

function agentPath(instance) {
  const project = instance?.project
  return instance?.path?.directory
    || instance?.path?.worktree
    || (typeof project === "string" ? project : project?.worktree)
    || projectLabel(instance)
    || instance?.id
    || ""
}

function serverAddress(instance) {
  return instance.address || `Server ${instance.id.slice(0, 6)}`
}

function instanceTitle(instance, withAddress = false) {
  if (!instance) return "OpenCode"
  const name = state.serverPreferences.get(instance.id)?.name || instance.serviceName
  const address = serverAddress(instance)
  if (!name) return address
  return withAddress ? `${name} · ${address}` : name
}

function agentStatus(instance) {
  const session = sessionFor(instance.id, instance.activeSessionId)
  const status = !instance.connected
    ? { label: "offline", className: "offline" }
    : session ? statusFor(session) : { label: "idle", className: "idle" }
  return { session, status }
}

function agentSummary(instances) {
  const counts = { working: 0, blocked: 0, idle: 0, offline: 0 }
  const blocked = []
  const seen = new Set()
  for (const instance of instances) {
    const { session, status } = agentStatus(instance)
    if (session) {
      const key = sessionKey(instance.id, session.id)
      if (seen.has(key)) continue
      seen.add(key)
    }
    if (status.className === "busy" || status.className === "retry") counts.working += 1
    else if (status.className === "attention") {
      counts.blocked += 1
      if (session) blocked.push({ instance, session })
    } else if (status.className === "idle") counts.idle += 1
    else counts.offline += 1
  }
  return { counts, blocked }
}

function renderAgentSummary(instances) {
  const { counts, blocked } = agentSummary(instances)
  const countItems = [
    ["working", counts.working, "working"],
    ["idle", counts.idle, "idle"],
    ["offline", counts.offline, "offline"],
  ].filter(([, count]) => count > 0)
  const summaryItems = counts.blocked ? [...countItems, ["blocked", counts.blocked]] : countItems
  const summaryLabel = summaryItems.map(([label, count]) => `${count} ${label}`).join(", ")
  const countsHtml = countItems.map(([label, count, className]) => `<span class="agent-count ${className}" title="${esc(`${count} ${label}`)}"><i aria-hidden="true"></i>${count}</span>`).join("")
  const currentIndex = blocked.findIndex(({ instance, session }) => routeMatches(instance.id, session.id))
  const nextBlocked = blocked[currentIndex >= 0 ? (currentIndex + 1) % blocked.length : 0]
  const alert = nextBlocked
    ? `<button type="button" class="agent-alert blocked" data-open-session="${esc(nextBlocked.session.id)}" data-instance-id="${esc(nextBlocked.instance.id)}" aria-label="Open next blocked session: ${esc(titleFor(nextBlocked.session))}" title="Open next blocked session"><i aria-hidden="true"></i><strong>${counts.blocked} blocked</strong></button>`
    : ""
  const summary = countsHtml ? `<button type="button" class="agent-summary" data-open-agents aria-label="Open terminals and sessions. ${esc(summaryLabel)}">${countsHtml}</button>` : ""
  return summary + alert
}

function renderAgentSort(mode, hasHerdr) {
  const options = [
    ...(hasHerdr ? [["herdr", "Herdr"]] : []),
    ["path", "Path"],
    ["recent", "Recency"],
    ["status", "Status"],
  ].map(([value, label]) => `<option value="${value}" ${mode === value ? "selected" : ""}>${label}</option>`).join("")
  return `<label class="agent-sort"><span>Sort by</span><select data-agent-sort aria-label="Sort terminals">${options}</select></label>`
}

function sortedAgentItems(instances, mode) {
  return sortAgentItems(instances.map((instance) => {
    const { session, status } = agentStatus(instance)
    return {
      instance,
      session,
      id: `${instance.id}:${instance.terminalId || ""}`,
      path: agentPath(instance),
      updated: session?.time?.updated || session?.time?.created || 0,
      status: status.className,
      statusDetails: status,
    }
  }), mode)
}

function renderNavigationCard(instance, session, status, details, tabName = "") {
  const openable = session && instance.connected
  const title = session ? titleFor(session) : instance.tui?.route === "home" ? "Home" : "No active session"
  const current = openable && routeMatches(instance.id, session.id) && (connectedTui(instance)?.instanceNonce || "") === (instance.terminalId || "")
  return `<button type="button" class="agent-card" ${current ? 'aria-current="true"' : ""} ${openable ? `data-open-session="${esc(session.id)}" data-instance-id="${esc(instance.id)}" data-terminal-id="${esc(instance.terminalId || "")}"` : "disabled"}>
    ${tabName ? `<span class="terminal-tab" title="${esc(tabName)}">${esc(tabName)}</span>` : ""}
    <span class="agent-main">
      <span class="agent-title">${esc(title)}</span>
      ${details.filter(Boolean).map((detail) => `<span class="agent-subtitle">${esc(detail)}</span>`).join("")}
    </span>
    <span class="badge ${esc(status.className)}">${esc(status.label)}</span>
  </button>`
}

function renderTerminalCard(card, session, status, tabName) {
  const instanceName = state.snapshot.instances.length > 1 ? instanceTitle(card) : ""
  const directory = tabName ? "" : card.path?.directory
  const subtitle = sessionSubtitle(session, instanceName || directory)
  const details = tabName ? [subtitle] : [card.terminalLabel, subtitle, instanceName && directory]
  return renderNavigationCard(card, session, status, details, tabName)
}

function renderTerminalGroup(group, index, depth = 0) {
  const expanded = !state.collapsedGroups.has(group.key)
  const cards = group.terminals.map((card) => {
    const { session, status } = agentStatus(card)
    return renderTerminalCard(card, session, status, card.tui.herdr?.tabName)
  }).join("")
  const children = group.children.map((child, i) => renderTerminalGroup(child, `${index}-${i}`, depth + 1)).join("")
  const icon = depth
    ? `<svg class="branch-icon" aria-hidden="true" viewBox="0 0 24 24"><circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/><path d="M6 3v12m12-6c0 5-4 9-9 9"/></svg>`
    : !group.project ? "" : `<span class="project-initial" aria-hidden="true" style="background-color:${esc(group.color || "#22a99a")}">${esc([...group.name][0].toUpperCase())}</span>`
  const branch = !depth && group.branch ? `<span class="project-branch">${esc(group.branch)}</span>` : ""
  return `<section class="terminal-group" style="--indent:${Math.min(depth, 3) * 12}px">
    <div class="server-heading">
      <h3><button type="button" class="server-toggle" data-toggle-group="${esc(group.key)}" title="${esc(group.fullBranch || group.name)}" aria-expanded="${expanded}" aria-controls="terminal-group-${index}">
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>
        ${icon}<span class="group-name${group.project ? " project-name" : ""}">${esc(group.name)}</span>${branch}<span class="server-count">${group.count}</span>
      </button></h3>
    </div>
    <div id="terminal-group-${index}" ${expanded ? "" : "hidden"}>
      ${cards ? `<div class="agent-list">${cards}</div>` : ""}${children}
    </div>
  </section>`
}

function renderAgentList(terminals) {
  if (!terminals.length) return `<div class="empty">No terminals connected.</div>`
  const hasHerdr = terminals.some((card) => card.tui.herdr)
  const mode = normalizeAgentSort(state.agentSort, hasHerdr)
  const sort = renderAgentSort(mode, hasHerdr)
  if (mode === "herdr") return sort + terminalSpaces(terminals).map((group, i) => renderTerminalGroup(group, i)).join("")
  return `${sort}<div class="agent-list">${sortedAgentItems(terminals, mode).map(({ instance, session, statusDetails }) =>
    renderTerminalCard(instance, session, statusDetails)
  ).join("")}</div>`
}

function renderServerSessions(instances, query) {
  if (!instances.length) return `<div class="empty">No OpenCode servers connected.</div>`
  const filtered = state.showArchived || query.trim()
  const pages = filtered ? state.searchPages : state.sessionPages
  return instances.map((instance) => {
    const name = instanceTitle(instance, true)
    const title = instanceTitle(instance)
    const address = serverAddress(instance)
    const { expanded, count, sessions } = serverSessionPage(state.snapshot.sessions, instance.id, query, {
      ...pages.get(instance.id),
      archived: state.showArchived,
      serverCount: instances.length,
      savedExpanded: state.serverPreferences.get(instance.id)?.expanded,
    })
    if (filtered && !count) return ""
    const remaining = count - sessions.length
    const cards = sessions.map((session) => {
      const status = instance.connected ? statusFor(session) : { label: "offline", className: "offline" }
      const card = renderNavigationCard(instance, session, status, [sessionSubtitle(session, session.directory, state.showArchived)])
      if (state.showArchived) return card
      return `<div class="session-row">
        ${card}
        <button type="button" class="icon-button archive-button" data-archive-session="${esc(session.id)}" data-instance-id="${esc(instance.id)}" aria-label="Archive ${esc(titleFor(session))}" title="Archive session" ${instance.connected ? "" : "disabled"}>
          ${ARCHIVE_ICON}
        </button>
      </div>`
    }).join("")
    const disabled = !instance.connected || state.creatingSession || state.switchingSessionId
    return `<section class="server-sessions">
      <div class="server-heading">
        <h3><button type="button" class="server-toggle" data-toggle-server="${esc(instance.id)}" aria-expanded="${expanded}" aria-controls="sessions-${esc(instance.id)}">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>
          <span>${esc(title)}${instance.connected ? "" : " · offline"}${title !== address ? `<small>${esc(address)}</small>` : ""}</span>
          <span class="server-count">${count.toLocaleString()}</span>
        </button></h3>
        <button type="button" class="icon-button" data-rename-server="${esc(instance.id)}" aria-label="Rename ${esc(name)}" title="Rename server">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m15 5 4 4M4 20l5-1L21 7a2.8 2.8 0 0 0-4-4L5 15Z"/></svg>
        </button>
        <button type="button" class="icon-button" data-new-session data-instance-id="${esc(instance.id)}" aria-label="New session on ${esc(name)}" title="New session" ${disabled ? "disabled" : ""}>+</button>
      </div>
      <div id="sessions-${esc(instance.id)}" ${expanded ? "" : "hidden"}>
        <div class="agent-list">${count ? cards : '<div class="sessions-empty">No sessions yet.</div>'}</div>
        ${expanded && remaining ? `<button type="button" class="button more-sessions" data-more-sessions="${esc(instance.id)}" data-limit="${sessions.length}">Show more · ${remaining} left</button>` : ""}
      </div>
    </section>`
  }).join("") || `<div class="empty">${state.showArchived && !query.trim() ? "No archived sessions." : "No matching sessions."}</div>`
}

function openServerNameEditor(instance) {
  const dialog = app.querySelector("[data-server-name-dialog]")
  dialog.dataset.instanceId = instance.id
  dialog.querySelector("small").textContent = serverAddress(instance)
  const input = dialog.querySelector("input")
  input.value = state.serverPreferences.get(instance.id)?.name || ""
  dialog.showModal()
  input.select()
}

function notificationSupport() {
  return window.isSecureContext && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window
}

function renderQuickMessageSettings() {
  const modes = state.agents.map((agent) => agent.name)
  const items = state.quickMessages.length ? `<div class="quick-message-rows">${state.quickMessages.map((item, index) => `<div class="quick-message-row">
    <span><strong>${esc(item.name)}</strong><small class="quick-message-mode" data-mode="${esc(item.mode)}">${esc(titleCase(item.mode))}</small></span>
    <div class="quick-message-row-actions">
      <button type="button" class="icon-button" data-move-quick-message="up" data-quick-message-index="${index}" aria-label="Move ${esc(item.name)} up" ${index === 0 ? "disabled" : ""}>↑</button>
      <button type="button" class="icon-button" data-move-quick-message="down" data-quick-message-index="${index}" aria-label="Move ${esc(item.name)} down" ${index === state.quickMessages.length - 1 ? "disabled" : ""}>↓</button>
      <button type="button" class="icon-button" data-edit-quick-message data-quick-message-index="${index}" aria-label="Edit ${esc(item.name)}" title="Edit"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 20 4.2-1 10.6-10.6a2 2 0 0 0-2.8-2.8L5.4 16.2 4 20Z"></path><path d="m14.5 7.1 2.8 2.8"></path></svg></button>
      <button type="button" class="icon-button danger" data-remove-quick-message data-quick-message-index="${index}" aria-label="Remove ${esc(item.name)}">×</button>
    </div>
  </div>`).join("")}</div>` : `<div class="quick-message-settings-empty">No quick messages yet.</div>`
  const edit = state.quickMessageEditor
  const modeChoices = edit ? [...new Set([...modes, edit.mode].filter(Boolean))] : []
  const editor = edit ? `<form class="quick-message-settings" data-quick-message-settings>
    <fieldset class="quick-message-editor" data-quick-message-editor>
      <div class="quick-message-editor-header"><strong>${edit.index < 0 ? "New quick message" : `Edit ${esc(state.quickMessages[edit.index]?.name || "quick message")}`}</strong></div>
      <label><span>Name</span><input name="name" value="${esc(edit.name)}" maxlength="100" required autocomplete="off"></label>
      <label><span>Message</span><textarea name="message" rows="3" maxlength="10000" required>${esc(edit.message)}</textarea></label>
      <label><span>Mode</span><select name="mode" class="quick-message-mode" data-mode="${esc(edit.mode)}" required>${edit.mode ? "" : `<option value="" selected disabled>Select mode</option>`}${modeChoices.map((mode) => `<option value="${esc(mode)}" ${mode === edit.mode ? "selected" : ""}>${esc(titleCase(mode))}${modes.includes(mode) ? "" : " (unavailable)"}</option>`).join("")}</select></label>
      <div class="quick-message-editor-actions"><button type="button" class="button" data-cancel-quick-message>Cancel</button><button type="submit" class="button primary">${edit.index < 0 ? "Add" : "Save changes"}</button></div>
    </fieldset>
  </form>` : ""
  return `<section class="settings-section">
    <div class="settings-section-header"><span><strong>Quick messages</strong><small>Press Send with an empty composer to choose one.</small></span><button type="button" class="button quick-message-add" data-add-quick-message aria-label="Add quick message" title="Add quick message" ${edit ? "disabled" : ""}>+</button></div>
    ${items}
    ${editor}
  </section>`
}

function renderNotificationSettings() {
  if (!state.notificationsOpen) return ""
  const subscribed = Boolean(state.notificationSubscription)
  const denied = "Notification" in window && Notification.permission === "denied"
  const browserStatus = !notificationSupport()
    ? "Requires a supported browser on HTTPS."
    : denied
      ? "Blocked in browser settings for this site."
      : subscribed ? "Enabled on this browser." : "Disabled on this browser."
  const ntfy = state.ntfySettings
  const choices = (backend, selected, disabled) => `<div class="notification-choices">
    <label class="notification-choice">
      <span><strong>Needs input</strong><small>Questions and permission requests</small></span>
      <input type="checkbox" data-${backend}-notification-preference="blockers" ${selected.blockers ? "checked" : ""} ${disabled ? "disabled" : ""}>
    </label>
    <label class="notification-choice">
      <span><strong>Task finished</strong><small>When an agent stops working</small></span>
      <input type="checkbox" data-${backend}-notification-preference="completed" ${selected.completed ? "checked" : ""} ${disabled ? "disabled" : ""}>
    </label>
  </div>`
  return `<div class="notification-overlay">
    <button type="button" class="notification-backdrop" data-close-notifications aria-label="Close settings"></button>
    <section class="notification-drawer" role="dialog" aria-modal="true" aria-labelledby="notification-title">
      <header class="notification-header">
        <div><h2 id="notification-title">Settings</h2><p>${state.notificationBusy ? "Saving…" : "Stored on this browser unless noted otherwise."}</p></div>
        <button type="button" class="icon-button" data-close-notifications aria-label="Close settings">×</button>
      </header>
      <div class="notification-content">
        ${renderQuickMessageSettings()}
        <section class="settings-section">
          <div class="settings-section-title"><strong>Notifications</strong><small>Configure each destination independently.</small></div>
          <div class="notification-backend">
          <div class="notification-backend-header"><span><strong>Browser on this device</strong><small>${esc(browserStatus)}</small></span><span class="badge ${subscribed ? "idle" : ""}">${subscribed ? "on" : "off"}</span></div>
          ${choices("browser", state.notificationPreferences, !subscribed || state.notificationBusy)}
          <button type="button" class="button ${subscribed ? "danger" : "primary"} notification-toggle" data-${subscribed ? "disable" : "enable"}-notifications ${state.notificationBusy || denied || !notificationSupport() ? "disabled" : ""}>${subscribed ? "Disable on this device" : "Enable on this device"}</button>
          </div>
          ${ntfy.available ? `<div class="notification-backend">
          <div class="notification-backend-header"><span><strong>ntfy</strong><small>Shared destination configured on the Pocket server.</small></span><span class="badge ${ntfy.enabled ? "idle" : ""}">${ntfy.enabled ? "on" : "off"}</span></div>
          ${choices("ntfy", ntfy.preferences, !ntfy.enabled || state.notificationBusy)}
          <button type="button" class="button ${ntfy.enabled ? "danger" : "primary"} notification-toggle" data-toggle-ntfy ${state.notificationBusy ? "disabled" : ""}>${ntfy.enabled ? "Disable ntfy" : "Enable ntfy"}</button>
          </div>` : ""}
        </section>
      </div>
    </section>
  </div>`
}

function applicationServerKey(value) {
  const padding = "=".repeat((4 - value.length % 4) % 4)
  const binary = atob((value + padding).replace(/-/g, "+").replace(/_/g, "/"))
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function subscriptionUsesKey(subscription, publicKey) {
  const current = subscription.options?.applicationServerKey
  if (!current) return true
  const expected = applicationServerKey(publicKey)
  const actual = new Uint8Array(current)
  return actual.length === expected.length && actual.every((value, index) => value === expected[index])
}

let notificationSettingsPromise = null
async function loadNotificationSettings() {
  if (notificationSettingsPromise) return notificationSettingsPromise
  notificationSettingsPromise = loadNotificationSettingsOnce()
  try { return await notificationSettingsPromise } finally { notificationSettingsPromise = null }
}

async function loadNotificationSettingsOnce() {
  state.notificationBusy = true
  render()
  try {
    state.notificationConfig = await api("/api/notifications")
    state.ntfySettings = state.notificationConfig.ntfy || state.ntfySettings
    if (notificationSupport()) {
      const registration = await navigator.serviceWorker.ready
      let subscription = await registration.pushManager.getSubscription()
      if (subscription && !subscriptionUsesKey(subscription, state.notificationConfig.publicKey)) {
        await api("/api/notifications/subscription", {
          method: "DELETE",
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        }).catch(() => {})
        await subscription.unsubscribe()
        subscription = null
      }
      state.notificationSubscription = subscription
      if (subscription) {
        const result = await api("/api/notifications/subscription", {
          method: "PUT",
          body: JSON.stringify({ subscription }),
        })
        state.notificationPreferences = result.preferences
      }
    }
  } catch (error) {
    showToast(error.message)
  } finally {
    state.notificationBusy = false
    render()
  }
}

async function enableNotifications() {
  state.notificationBusy = true
  render()
  try {
    const config = state.notificationConfig || await api("/api/notifications")
    state.notificationConfig = config
    const permission = await Notification.requestPermission()
    if (permission !== "granted") throw new Error(`Notifications are ${permission}`)
    const registration = await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKey(config.publicKey),
    })
    const result = await api("/api/notifications/subscription", {
      method: "PUT",
      body: JSON.stringify({ subscription, preferences: state.notificationPreferences }),
    })
    state.notificationSubscription = subscription
    state.notificationPreferences = result.preferences
    showToast("Notifications enabled")
  } catch (error) {
    showToast(error.message)
  } finally {
    state.notificationBusy = false
    render()
  }
}

async function disableNotifications() {
  const subscription = state.notificationSubscription
  if (!subscription) return
  state.notificationBusy = true
  render()
  try {
    const unsubscribed = await subscription.unsubscribe()
    if (!unsubscribed) throw new Error("The browser could not remove this subscription")
    state.notificationSubscription = null
    await api("/api/notifications/subscription", {
      method: "DELETE",
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    })
    showToast("Notifications disabled")
  } catch (error) {
    showToast(error.message)
  } finally {
    state.notificationBusy = false
    render()
  }
}

async function saveNotificationPreferences() {
  const subscription = state.notificationSubscription
  if (!subscription) return
  state.notificationBusy = true
  render()
  try {
    const result = await api("/api/notifications/subscription", {
      method: "PUT",
      body: JSON.stringify({ subscription, preferences: state.notificationPreferences }),
    })
    state.notificationPreferences = result.preferences
  } catch (error) {
    showToast(error.message)
  } finally {
    state.notificationBusy = false
  }
  render()
}

async function saveNtfySettings(update) {
  if (!state.ntfySettings.available) return
  state.notificationBusy = true
  render()
  try {
    state.ntfySettings = await api("/api/notifications/ntfy", {
      method: "PUT",
      body: JSON.stringify(update),
    })
  } catch (error) {
    showToast(error.message)
  } finally {
    state.notificationBusy = false
  }
  render()
}

function saveQuickMessageSettings() {
  const edit = state.quickMessageEditor
  if (!edit) return false
  const form = app.querySelector("[data-quick-message-settings]")
  if (form) {
    edit.name = form.elements.name.value
    edit.message = form.elements.message.value
    edit.mode = form.elements.mode.value
  }
  const [message] = normalizeQuickMessages([edit])
  const duplicate = message && state.quickMessages.some((item, index) => index !== edit.index && item.name.toLocaleLowerCase() === message.name.toLocaleLowerCase())
  if (!message || duplicate) {
    showToast("Give the quick message a unique name, message, and mode.")
    return false
  }
  const previous = state.quickMessages
  const next = [...previous]
  if (edit.index < 0) next.push(message)
  else next[edit.index] = message
  state.quickMessages = next
  if (!persistQuickMessages()) {
    state.quickMessages = previous
    showToast("Quick messages could not be saved in this browser.")
    return false
  }
  state.quickMessageEditor = null
  showToast("Quick message saved")
  state.renderedNotifications = ""
  state.renderedQuickMessages = ""
  render()
  return true
}

function closeSettings() {
  state.quickMessages = loadQuickMessages()
  state.quickMessageEditor = null
  state.notificationsOpen = false
  state.renderedQuickMessages = ""
  render()
}

function renderConversationHeader(empty, offline) {
  const missing = empty && !offline && state.routeSessionId
  return `<header class="topbar conversation-topbar">
      <div class="topbar-row">
        <button class="icon-button agent-drawer-button${offline ? " offline-disabled" : ""}" data-open-agents aria-label="Open terminals and sessions" title="Terminals and sessions" ${offline ? 'aria-disabled="true"' : ""}>☰</button>
        <h1 class="session-title" data-session-title>${empty ? "OpenCode Pocket" : ""}</h1>
        <div class="agent-radar" data-agent-radar ${offline ? "hidden" : ""}></div>
        <div class="conversation-actions" data-conversation-actions ${empty ? "hidden" : ""}>
          <button class="icon-button conversation-actions-button" data-toggle-conversation-actions aria-label="Conversation actions" aria-haspopup="menu" aria-expanded="false" title="Conversation actions"><span aria-hidden="true">⋮</span></button>
          <div class="conversation-actions-menu" data-conversation-actions-menu role="menu" hidden>
            <div class="conversation-usage" aria-label="Conversation usage">
              <span><strong>Context</strong><small data-context-usage>0 tokens</small></span>
              <span><strong>Cost</strong><small data-cost-usage>$0.00 spent</small></span>
            </div>
            <button type="button" class="conversation-action" data-open-sessions role="menuitem"><span>Recent sessions</span><small>Switch or create</small></button>
            <button type="button" class="conversation-action" data-open-changes role="menuitem" disabled><span>Git changes</span><small data-changes-menu-summary>No changes</small></button>
            <button type="button" class="conversation-action" data-archive-session="${esc(state.routeSessionId)}" data-instance-id="${esc(state.routeInstanceId)}" role="menuitem"><span>Archive session</span></button>
          </div>
        </div>
      </div>
      <div class="session-context" ${empty ? "hidden" : ""}>
        <span data-session-meta></span>
        <span class="badge idle" data-session-status>idle</span>
      </div>
    </header>
    <div data-messages>${empty ? `<div class="no-session">
      <img src="/icon.svg" alt="" width="88" height="88">
      <strong>${offline ? "Server is currently offline" : missing ? "Session not found." : "Choose a terminal or session"}</strong>
      ${offline
        ? `<button type="button" class="select-instance-button" data-retry-server ${state.retryingServer ? "disabled" : ""}><span aria-hidden="true">↻</span>${state.retryingServer ? "Checking…" : "Retry"}</button>`
        : missing
        ? `<button type="button" class="select-instance-button" data-back><span aria-hidden="true">←</span>Back</button>`
        : `<button type="button" class="select-instance-button" data-open-agents><span aria-hidden="true">☰</span>Browse</button>`}
    </div>` : ""}</div>
    <div class="agent-swipe-edge" data-agent-swipe-edge aria-hidden="true" ${offline ? "hidden" : ""}></div>`
}

function renderAgentDrawer() {
  return `<div class="agent-drawer-overlay" data-agent-drawer-overlay hidden>
      <button type="button" class="agent-drawer-backdrop" data-close-agents aria-label="Close sidebar" tabindex="-1"></button>
      <aside class="agent-drawer" role="dialog" aria-modal="true" aria-labelledby="agent-drawer-title">
        <header class="agent-drawer-header">
          <h2 id="agent-drawer-title">OpenCode Pocket</h2>
          <div class="agent-drawer-actions">
            <button type="button" class="icon-button notification-button${state.notificationSubscription || state.ntfySettings.enabled ? " enabled" : ""}" data-notifications aria-label="Settings" title="Settings"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"></path><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.09A1.7 1.7 0 0 0 8.5 19.3a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3v-4h.09A1.7 1.7 0 0 0 4.7 8.5a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.09A1.7 1.7 0 0 0 15.5 4.7a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.1.38.3.72.6 1 .3.28.7.42 1.1.4h.09v4h-.09A1.7 1.7 0 0 0 19.4 15Z"></path></svg></button>
            <button type="button" class="icon-button refresh-button" data-refresh aria-label="Refresh terminals and sessions" title="Refresh"><span aria-hidden="true">↻</span></button>
            <button type="button" class="icon-button" data-close-agents aria-label="Close sidebar">×</button>
          </div>
        </header>
        <div class="drawer-tabs" role="tablist" aria-label="Browse OpenCode">
          <button type="button" role="tab" id="terminals-tab" data-drawer-tab="terminals" aria-controls="drawer-panel">${TERMINAL_ICON}Terminals <span></span></button>
          <button type="button" role="tab" id="sessions-tab" data-drawer-tab="sessions" aria-controls="drawer-panel">${SESSION_ICON}Sessions <span></span></button>
        </div>
        <div class="drawer-panel" role="tabpanel" id="drawer-panel">
          <div class="model-search-wrap session-search" hidden>
            <input type="search" data-session-search autocomplete="off">
            <button type="button" class="icon-button archive-button" data-toggle-archived aria-label="Show archived sessions">${ARCHIVE_ICON}</button>
          </div>
          <div class="agent-drawer-content" data-agent-drawer-content></div>
        </div>
      </aside>
    </div>`
}

function renderConversationShell(empty = false, offline = false) {
  const draft = empty ? "" : state.messageDrafts.get(conversationKey()) || ""
  return `<div class="shell conversation${empty ? " empty-conversation" : ""}">
    ${renderConversationHeader(empty, offline)}
    <dialog class="server-dialog" data-server-name-dialog aria-labelledby="rename-title">
      <form data-rename-form>
        <h2 id="rename-title">Rename server</h2>
        <small></small>
        <label>Server name<input name="serverName" maxlength="48" autocomplete="off" autofocus></label>
        <div class="dialog-actions">
          <button type="button" class="button" data-cancel-dialog>Cancel</button>
          <button class="button primary" type="submit">Save</button>
        </div>
      </form>
    </dialog>
    <dialog class="server-dialog" data-archive-dialog aria-labelledby="archive-title" aria-describedby="archive-session archive-server archive-description">
      <form data-archive-form>
        <h2 id="archive-title">Archive session?</h2>
        <strong id="archive-session"></strong>
        <small id="archive-server"></small>
        <div id="archive-description">OpenCode will hide this session from the list and keep its messages.</div>
        <div class="dialog-error" role="alert"></div>
        <fieldset>
          <div class="dialog-actions">
            <button type="button" class="button" data-cancel-dialog autofocus>Cancel</button>
            <button type="submit" class="button primary">Archive</button>
          </div>
        </fieldset>
      </form>
    </dialog>
    <dialog class="server-dialog" data-create-dialog aria-labelledby="create-title">
      <form data-create-form>
        <h2 id="create-title" tabindex="-1" autofocus>New session</h2>
        <fieldset>
          <div class="create-terminal" data-create-terminal hidden></div>
          <label>Server<select name="server"></select></label>
          <label>Working directory<textarea name="directory" rows="2" required autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea></label>
          <div data-directory-choices></div>
          <div class="dialog-error" role="alert"></div>
          <div class="dialog-actions">
            <button type="button" class="button" data-cancel-dialog>Cancel</button>
            <button class="button primary" type="submit">Create session</button>
          </div>
        </fieldset>
      </form>
    </dialog>
    <div class="changes-overlay" data-changes-overlay hidden>
      <button type="button" class="changes-backdrop" data-close-changes aria-label="Close session changes"></button>
      <section class="changes-drawer" role="dialog" aria-modal="true" aria-labelledby="changes-title">
        <header class="changes-header">
          <div><h2 id="changes-title">Session changes</h2><p data-changes-summary></p></div>
          <button type="button" class="icon-button" data-close-changes aria-label="Close session changes">×</button>
        </header>
        <div class="changes-content" data-changes-content></div>
      </section>
    </div>
    <div class="sessions-overlay" data-sessions-overlay hidden>
      <button type="button" class="sessions-backdrop" data-close-sessions aria-label="Close sessions"></button>
      <section class="sessions-drawer" role="dialog" aria-modal="true" aria-labelledby="sessions-title">
        <header class="sessions-header">
          <div><h2 id="sessions-title">Recent sessions</h2><p data-sessions-summary></p></div>
          <button type="button" class="icon-button" data-close-sessions aria-label="Close sessions">×</button>
        </header>
        <div class="sessions-content" data-sessions-content></div>
      </section>
    </div>
    <div class="stop-confirm-overlay" data-stop-confirm-overlay hidden>
      <button type="button" class="stop-confirm-backdrop" data-cancel-stop aria-label="Keep agent working"></button>
      <section class="stop-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="stop-confirm-title" aria-describedby="stop-confirm-description">
        <div class="stop-confirm-icon" aria-hidden="true"><span></span></div>
        <h2 id="stop-confirm-title" data-stop-confirm-title>Stop this agent?</h2>
        <p id="stop-confirm-description">The current response in <strong data-stop-confirm-session></strong> will be interrupted. Work already completed will remain.</p>
        <div class="stop-confirm-actions">
          <button type="button" class="button primary" data-cancel-stop>Keep working</button>
          <button type="button" class="button danger" data-confirm-stop>Stop agent</button>
        </div>
      </section>
    </div>
    <div class="model-overlay" data-model-overlay hidden>
      <button type="button" class="model-backdrop" data-close-models aria-label="Close model selection"></button>
      <section class="model-drawer" role="dialog" aria-modal="true" aria-labelledby="model-title">
        <header class="model-header">
          <div><h2 id="model-title">Select model</h2><p data-model-summary></p></div>
          <button type="button" class="icon-button" data-close-models aria-label="Close model selection">×</button>
        </header>
        <div class="model-search-wrap"><input type="search" data-model-search placeholder="Search models or providers" autocomplete="off" aria-label="Search models"></div>
        <div class="model-content" data-model-content></div>
      </section>
    </div>
    <div class="quick-message-overlay" data-quick-message-overlay hidden>
      <button type="button" class="quick-message-backdrop" data-close-quick-messages aria-label="Close quick messages"></button>
      <section class="quick-message-drawer" role="dialog" aria-modal="true" aria-labelledby="quick-message-title">
        <header class="quick-message-header">
          <div><h2 id="quick-message-title">Quick messages</h2><p>Choose one to switch mode and send immediately.</p></div>
          <button type="button" class="icon-button" data-close-quick-messages aria-label="Close quick messages">×</button>
        </header>
        <div class="quick-message-content" data-quick-message-content></div>
      </section>
    </div>
    <div data-notification-settings></div>
    <div class="composer-wrap" ${empty ? "hidden" : ""}>
      <button type="button" class="scroll-latest" data-scroll-latest hidden>Scroll to bottom <span aria-hidden="true">↓</span></button>
      <section class="attention-sheet" data-attention-sheet hidden>
        <button type="button" class="attention-sheet-toggle" data-toggle-attention aria-expanded="true">
          <span><strong>Needs input</strong><small data-attention-summary></small></span>
          <span class="attention-sheet-action" data-attention-action>Hide</span>
        </button>
        <div class="attention-sheet-body" data-attention></div>
      </section>
      <form class="composer" data-composer>
        <div class="composer-input">
          <div class="attachment-previews" data-attachment-previews hidden></div>
          <div class="composer-toolbar">
            <div class="mode-picker">
              <label><span>Mode</span><select data-agent-select aria-label="OpenCode mode"><option value="">Loading modes…</option></select></label>
              <button type="button" class="mode-cycle" data-cycle-agent hidden aria-label="Switch to next mode" title="Switch to next mode">↻</button>
              <div class="model-controls">
                <button type="button" class="model-picker-button" data-open-models aria-label="Select model" title="Select model">Model</button>
                <select data-variant-select aria-label="Thinking effort" title="Thinking effort" hidden></select>
              </div>
            </div>
            <div class="composer-tools">
              <input type="file" data-image-input accept="image/gif,image/jpeg,image/png,image/webp" multiple hidden>
              <button type="button" class="attach-button" data-attach-image aria-label="Attach images" title="Attach images">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m20.5 11.5-8.8 8.8a6 6 0 0 1-8.5-8.5l9.6-9.6a4 4 0 0 1 5.7 5.7l-9.6 9.6a2 2 0 0 1-2.8-2.8l8.8-8.8"></path></svg>
              </button>
              <button type="button" class="dictate-button" data-dictate hidden aria-label="Start dictation" aria-pressed="false" title="Start dictation">
                <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"></rect><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"></path></svg>
              </button>
            </div>
          </div>
          <textarea name="message" rows="1" placeholder="Message OpenCode…" autocomplete="off" aria-keyshortcuts="Enter" title="Enter to send, Shift+Enter for a new line">${esc(draft)}</textarea>
        </div>
        <div class="composer-actions">
          <button type="button" class="stop-button" data-stop hidden aria-label="Stop current request" title="Stop current request">
            <span class="activity-ring" aria-hidden="true"></span>
            <span class="stop-square" aria-hidden="true"></span>
          </button>
          <button type="submit" class="send-button" data-send-message aria-label="Send message" title="Send message">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"></path><path d="m22 2-11 11"></path></svg>
          </button>
        </div>
      </form>
    </div>
    <div data-toast></div>
  </div>`
}

function updateAgentSelector() {
  const select = app.querySelector("[data-agent-select]")
  const cycle = app.querySelector("[data-cycle-agent]")
  if (!select || !cycle) return
  const sessionKey = conversationKey()
  const agents = state.agentSessionId === sessionKey ? state.agents : []
  const key = JSON.stringify(agents)
  if (state.renderedAgents !== key) {
    select.innerHTML = agents.length
      ? agents.map((agent) => `<option value="${esc(agent.name)}" title="${esc(agent.description)}">${esc(titleCase(agent.name))}</option>`).join("")
      : `<option value="">Loading modes…</option>`
    state.renderedAgents = key
  }
  select.disabled = agents.length === 0 || state.switchingAgentSession === sessionKey
  const selected = state.selectedAgents.get(sessionKey)
  if (selected && agents.some((agent) => agent.name === selected)) select.value = selected
  select.form.dataset.mode = select.value
  const currentIndex = agents.findIndex((agent) => agent.name === selected)
  const next = agents.length ? agents[(currentIndex + 1) % agents.length] : null
  cycle.hidden = agents.length < 2
  cycle.disabled = state.switchingAgentSession === sessionKey
  if (next) {
    cycle.setAttribute("aria-label", `Switch to ${next.name} mode`)
    cycle.title = `Switch to ${next.name}`
  }
  updateModelControl()
}

function selectedAgent() {
  return state.selectedAgents.get(conversationKey()) || ""
}

function currentModel() {
  const agent = selectedAgent()
  if (!agent) return null
  const selected = state.selectedModels.get(modelSelectionKey(state.routeInstanceId, state.routeSessionId, agent))
  return composerModel(selected, sessionFor(state.routeInstanceId, state.routeSessionId), agent, state.agents.find((item) => item.name === agent)?.model)
}

function catalogModel(ref = currentModel()) {
  if (!ref) return null
  return state.models.find((model) => model.providerID === ref.providerID && model.modelID === ref.modelID) || null
}

function updateModelControl() {
  const button = app.querySelector("[data-open-models]")
  const select = app.querySelector("[data-variant-select]")
  if (!button || !select) return
  const ref = currentModel()
  const model = catalogModel(ref)
  button.textContent = model?.name || ref?.modelID || "Model"
  button.title = ref ? `${model?.name || ref.modelID} · ${model?.providerName || ref.providerID}${ref.variant ? ` · ${ref.variant}` : ""}` : "Select model"
  button.disabled = state.loadingMessages || !selectedAgent() || state.modelSessionId !== conversationKey() || state.models.length === 0
  button.classList.toggle("incompatible", model?.supportsImages === false)

  const variants = model?.variants || []
  const unlisted = ref?.variant && !variants.includes(ref.variant) ? ref.variant : ""
  select.hidden = !variants.length && !unlisted
  if (select.hidden) return
  select.disabled = button.disabled || !model
  const key = JSON.stringify([variants, unlisted])
  if (select.dataset.options !== key) {
    const choices = variants.length ? variants : ["default"]
    select.replaceChildren(...choices.map((id) => new Option(id, id)))
    if (unlisted) {
      const option = new Option(unlisted, unlisted)
      option.disabled = true
      select.add(option)
    }
    select.dataset.options = key
  }
  select.value = ref.variant || "default"
}

function setModelPickerOpen(open) {
  state.modelPickerOpen = open
  if (open) state.modelQuery = ""
  document.body.classList.toggle("model-open", open)
  updateModelSheet()
}

function updateModelSheet() {
  const overlay = app.querySelector("[data-model-overlay]")
  const content = app.querySelector("[data-model-content]")
  const search = app.querySelector("[data-model-search]")
  if (!overlay || !content || !search) return
  overlay.hidden = !state.modelPickerOpen
  if (!state.modelPickerOpen) return
  if (search.value !== state.modelQuery) search.value = state.modelQuery
  const needle = state.modelQuery.trim().toLowerCase()
  const attachments = state.messageAttachments.get(conversationKey()) || []
  const selected = currentModel()
  const models = state.models.filter((model) => !needle || `${model.name} ${model.modelID} ${model.providerName} ${model.providerID}`.toLowerCase().includes(needle))
  app.querySelector("[data-model-summary]").textContent = `${titleCase(selectedAgent())} mode · ${state.models.length} available`
  content.innerHTML = models.length ? models.map((model) => {
    const active = selected?.providerID === model.providerID && selected?.modelID === model.modelID
    const incompatible = attachments.length > 0 && !supportsImages(model)
    return `<button type="button" class="model-choice${active ? " current" : ""}" data-model-provider="${esc(model.providerID)}" data-model-id="${esc(model.modelID)}" ${incompatible ? "disabled" : ""}>
      <span><strong>${esc(model.name)}</strong><small>${esc(model.providerName)} · ${esc(model.modelID)}</small></span>
      <em>${incompatible ? "No image input" : active ? "Selected" : ""}</em>
    </button>`
  }).join("") : `<div class="models-empty">No matching models.</div>`
}

function setQuickMessagesOpen(open, replaceDraft = false) {
  state.quickMessagesOpen = open
  state.quickMessagesReplaceDraft = open && replaceDraft
  document.body.classList.toggle("quick-messages-open", open)
  updateQuickMessagesSheet()
}

function updateQuickMessagesSheet() {
  const overlay = app.querySelector("[data-quick-message-overlay]")
  const content = app.querySelector("[data-quick-message-content]")
  if (!overlay || !content) return
  overlay.hidden = !state.quickMessagesOpen
  if (!state.quickMessagesOpen) return
  const agents = state.agentSessionId === conversationKey() ? state.agents : []
  const warning = state.quickMessagesReplaceDraft ? `<div class="quick-message-warning"><strong>Current input will be cleared</strong><small>Choosing a quick message replaces your draft and removes its attachments.</small></div>` : ""
  const choices = state.quickMessages.length ? state.quickMessages.map((item, index) => {
    const available = quickMessageModeAvailable(item, agents)
    return `<button type="button" class="quick-message-choice" data-send-quick-message="${index}" ${available && state.quickMessageSending !== conversationKey() ? "" : "disabled"}>
      <span><strong>${esc(item.name)}</strong><small>${esc(item.message)}</small></span>
      <em class="badge quick-message-mode${available ? "" : " attention"}" data-mode="${esc(item.mode)}">${esc(titleCase(item.mode))}${available ? "" : " unavailable"}</em>
    </button>`
  }).join("") : `<div class="quick-message-empty"><p>No quick messages configured.</p><button type="button" class="button primary" data-open-quick-message-settings>Open Settings</button></div>`
  const html = `${warning}${choices}`
  if (state.renderedQuickMessages !== html) {
    content.innerHTML = html
    state.renderedQuickMessages = html
  }
}

function selectModel(providerID, modelID, variant) {
  if (state.loadingMessages) return
  const agent = selectedAgent()
  const model = state.models.find((item) => item.providerID === providerID && item.modelID === modelID)
  if (!agent || !model) return
  const key = modelSelectionKey(state.routeInstanceId, state.routeSessionId, agent)
  const observed = state.observedModels.get(key)
  state.selectedModels.set(key, {
    ...modelChoice(model, currentModel(), variant),
    observedMessageId: observed?.messageId,
    observedCreated: observed?.created,
    local: true,
  })
  persistModelSelections()
  setModelPickerOpen(false)
  updateModelControl()
  updateAttachmentView()
}

async function switchAgent(agent) {
  const iid = state.routeInstanceId
  const sid = state.routeSessionId
  const key = conversationKey(iid, sid)
  if (!agent || !key || state.switchingAgentSession === key) return false
  const previous = state.selectedAgents.get(key)
  if (previous === agent) return true
  state.selectedAgents.set(key, agent)
  state.switchingAgentSession = key
  updateAgentSelector()
  updateModelSheet()
  try {
    await api(sessionApiPath(iid, sid, "agent"), {
      method: "POST",
      body: JSON.stringify({ agent }),
    })
    return true
  } catch (error) {
    if (previous) state.selectedAgents.set(key, previous)
    else state.selectedAgents.delete(key)
    showToast(error.message)
    return false
  } finally {
    if (state.switchingAgentSession === key) state.switchingAgentSession = ""
    if (routeMatches(iid, sid)) updateAgentSelector()
  }
}

async function sendQuickMessage(index) {
  if (state.loadingMessages) return showToast("Wait for the conversation to load.")
  const item = state.quickMessages[index]
  const key = conversationKey()
  const form = app.querySelector("[data-composer]")
  const textarea = form?.elements.message
  if (!item || !key || !textarea || state.quickMessageSending === key || state.sendingMessages.has(key)) return
  if (state.agentSessionId !== key || !quickMessageModeAvailable(item, state.agents)) return showToast(`${item.mode} mode is not available in this session.`)
  const replaceDraft = state.quickMessagesReplaceDraft
  state.quickMessageSending = key
  setQuickMessagesOpen(false)
  if (replaceDraft) state.messageAttachments.delete(key)
  textarea.value = item.message
  textarea.dispatchEvent(new Event("input", { bubbles: true }))
  textarea.readOnly = true
  textarea.focus({ preventScroll: true })
  updateAttachmentView()
  const switched = await switchAgent(item.mode)
  if (state.quickMessageSending === key) state.quickMessageSending = ""
  if (textarea.isConnected) textarea.readOnly = false
  if (key === conversationKey()) updateAttachmentView()
  if (!switched || key !== conversationKey() || !form.isConnected) return
  textarea.focus({ preventScroll: true })
  if (selectedAgent() !== item.mode) return showToast("Mode changed before the quick message could be sent.")
  form.requestSubmit()
}

function updateAttention(force = false) {
  const slot = app.querySelector("[data-attention]")
  const sheet = app.querySelector("[data-attention-sheet]")
  if (!slot || !sheet) return
  const question = pendingQuestion(state.routeInstanceId, state.routeSessionId)
  const permission = pendingPermission(state.routeInstanceId, state.routeSessionId)
  const requestKey = scopedKey(state.routeInstanceId, questionId(question), permissionId(permission))
  const key = JSON.stringify([question || null, permission || null])

  if (!question && !permission) {
    sheet.hidden = true
    state.attentionRequest = ""
    state.attentionCollapsed = false
  } else {
    if (state.attentionRequest !== requestKey) {
      state.attentionRequest = requestKey
      state.attentionCollapsed = false
    }
    sheet.hidden = false
    sheet.classList.toggle("collapsed", state.attentionCollapsed)
    const toggle = sheet.querySelector("[data-toggle-attention]")
    toggle.setAttribute("aria-expanded", String(!state.attentionCollapsed))
    sheet.querySelector("[data-attention-action]").textContent = state.attentionCollapsed ? "Show" : "Hide"
    sheet.querySelector("[data-attention-summary]").textContent = question && permission
      ? "Question and permission waiting"
      : question ? "Question waiting" : "Permission waiting"
  }

  if (force || state.renderedAttention !== key) {
    slot.innerHTML = `${renderQuestionCard(question)}${renderPermissionCard(permission)}`
    state.renderedAttention = key
  }
}

function setChangesOpen(open) {
  if (open && state.conversationActionsOpen) setConversationActionsOpen(false)
  if (open && state.sessionsOpen) setSessionsOpen(false)
  if (open && state.agentDrawerOpen) setAgentDrawerOpen(false)
  state.changesOpen = open
  document.body.classList.toggle("changes-open", open)
  if (open) state.followMessages = false
  else state.followMessages = isNearBottom()
  updateChangesView()
}

function resetSessionBrowser() {
  state.showArchived = false
  state.sessionPages.clear()
  state.searchPages.clear()
  app.querySelector("[data-session-search]").value = ""
  app.querySelector("[data-agent-drawer-content]").scrollTop = 0
}

function updateSessionFilter() {
  state.drawerTab = "sessions"
  state.searchPages.clear()
  updateAgentNavigation()
  app.querySelector("[data-agent-drawer-content]").scrollTop = 0
}

function updateSidebarWidth() {
  updateAgentNavigation()
  if (!state.routeSessionId) return
  resizeComposerTextarea()
  if (state.followMessages) scrollToLatest()
  else updateScrollToLatestButton()
}

function syncSidebarLayout() {
  if (agentSwipe) finishAgentSwipe(state.agentDrawerOpen)
  state.agentDrawerOpen = false
  document.body.classList.remove("agent-drawer-open")
  app.classList.toggle("desktop", desktop.matches)
  const drawer = app.querySelector(".agent-drawer")
  drawer.setAttribute("role", desktop.matches ? "navigation" : "dialog")
  if (desktop.matches) drawer.removeAttribute("aria-modal")
  else drawer.setAttribute("aria-modal", "true")
  const close = drawer.querySelector("[data-close-agents]")
  close.textContent = desktop.matches ? "‹" : "×"
  close.title = desktop.matches ? "Collapse sidebar" : "Close sidebar"
  close.setAttribute("aria-label", close.title)
  updateSidebarWidth()
}

function setAgentDrawerOpen(open) {
  if (open && state.conversationActionsOpen) setConversationActionsOpen(false)
  if (open && state.changesOpen) setChangesOpen(false)
  if (open && state.sessionsOpen) setSessionsOpen(false)
  if (desktop.matches) {
    state.sidebarCollapsed = !open
    try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(!open)) } catch {}
    updateSidebarWidth()
  } else {
    state.agentDrawerOpen = open
    document.body.classList.toggle("agent-drawer-open", open)
    if (!open) resetSessionBrowser()
    updateAgentNavigation()
  }
  if (open) app.querySelector('[data-drawer-tab][aria-selected="true"]')?.focus({ preventScroll: true })
  else app.querySelector(".agent-drawer-button")?.focus({ preventScroll: true })
}

function selectDrawerTab(tab) {
  state.drawerTab = tab
  try { localStorage.setItem(DRAWER_TAB_KEY, tab) } catch {}
  updateAgentNavigation()
  app.querySelector("[data-agent-drawer-content]").scrollTop = 0
  app.querySelector('[data-drawer-tab][aria-selected="true"]').focus()
}

function updateAgentNavigation() {
  const radar = app.querySelector("[data-agent-radar]")
  const overlay = app.querySelector("[data-agent-drawer-overlay]")
  const content = app.querySelector("[data-agent-drawer-content]")
  const pinned = desktop.matches && !state.sidebarCollapsed && !state.serverOffline
  app.classList.toggle("sidebar-open", pinned)
  overlay.hidden = !pinned && !state.agentDrawerOpen && !agentSwipe?.active
  if (!radar || state.serverOffline) return
  const instances = state.snapshot.instances || []
  const cards = terminalCards(instances, state.sessionsById)
  const radarHtml = renderAgentSummary(cards)
  if (radar.innerHTML !== radarHtml) radar.innerHTML = radarHtml
  if (overlay.hidden) return

  const terminals = cards.filter((card) => card.terminalId)
  const search = overlay.querySelector("[data-session-search]")
  const tab = state.drawerTab || (terminals.length && document.activeElement !== search ? "terminals" : "sessions")
  const sessions = tab === "sessions"
  const counts = {
    terminals: terminals.length,
    sessions: state.snapshot.sessions.filter(isListedSession).length,
  }
  for (const button of overlay.querySelectorAll("[data-drawer-tab]")) {
    const selected = button.dataset.drawerTab === tab
    button.setAttribute("aria-selected", String(selected))
    button.tabIndex = selected ? 0 : -1
    button.querySelector("span").textContent = counts[button.dataset.drawerTab]
    if (selected && document.activeElement?.matches("[data-drawer-tab]") && document.activeElement !== button) {
      button.focus({ preventScroll: true })
    }
  }
  overlay.querySelector("#drawer-panel").setAttribute("aria-labelledby", `${tab}-tab`)
  search.parentElement.hidden = !sessions
  search.placeholder = state.showArchived ? "Search archived sessions" : "Search sessions"
  search.setAttribute("aria-label", `${search.placeholder} by title or directory`)
  const archiveToggle = overlay.querySelector("[data-toggle-archived]")
  archiveToggle.setAttribute("aria-pressed", String(state.showArchived))
  archiveToggle.title = state.showArchived ? "Back to sessions" : "Show archived sessions"
  const drawerHtml = sessions ? renderServerSessions(instances, search.value) : renderAgentList(terminals)
  if (state.renderedAgentNavigation !== drawerHtml) {
    const focusedServer = document.activeElement?.dataset.toggleServer
    const focusedGroup = document.activeElement?.dataset.toggleGroup
    content.innerHTML = drawerHtml
    state.renderedAgentNavigation = drawerHtml
    if (focusedServer) content.querySelector(`[data-toggle-server="${CSS.escape(focusedServer)}"]`)?.focus({ preventScroll: true })
    if (focusedGroup) content.querySelector(`[data-toggle-group="${CSS.escape(focusedGroup)}"]`)?.focus({ preventScroll: true })
  }
}

function sessionDirectory(instance, tui) {
  if (!tui) return undefined
  return tui.directory || sessionFor(instance.id, state.routeSessionId)?.directory || ""
}

function renderSessionDrawer(directory) {
  const sessions = recentRootSessions(state.snapshot.sessions, state.routeInstanceId, directory)
  const newLabel = state.creatingSession ? "Creating session…" : "New session"
  const choices = sessions.length
    ? `<div class="session-choices">${sessions.map((session) => {
      const status = statusFor(session)
      const current = session.id === state.routeSessionId
      const disabled = current || Boolean(state.switchingSessionId) || state.creatingSession
      const detail = sessionSubtitle(session, session.directory)
      return `<button type="button" class="session-choice${current ? " current" : ""}" data-switch-session="${esc(session.id)}" ${disabled ? "disabled" : ""} ${current ? 'aria-current="true"' : ""}>
        <span class="session-choice-main"><strong>${esc(titleFor(session))}</strong><small>${esc(detail || session.id)}</small></span>
        <span class="badge ${esc(status.className)}">${esc(current ? "current" : status.label)}</span>
      </button>`
    }).join("")}</div>`
    : `<div class="sessions-empty">No recent sessions.</div>`
  return `<button type="button" class="button primary new-session-button" data-new-session ${state.creatingSession || Boolean(state.switchingSessionId) ? "disabled" : ""}>${newLabel}</button>${choices}`
}

function setConversationActionsOpen(open, restoreFocus = false) {
  state.conversationActionsOpen = open
  const trigger = app.querySelector("[data-toggle-conversation-actions]")
  const menu = app.querySelector("[data-conversation-actions-menu]")
  if (!trigger || !menu) return
  trigger.setAttribute("aria-expanded", String(open))
  menu.hidden = !open
  if (open) requestAnimationFrame(() => menu.querySelector("[role=menuitem]:not(:disabled)")?.focus())
  else if (restoreFocus) trigger.focus()
}

function updateConversationUsage(session) {
  const context = app.querySelector("[data-context-usage]")
  const cost = app.querySelector("[data-cost-usage]")
  if (!context || !cost) return
  const usage = conversationUsage(state.messages, state.models, session?.cost)
  context.textContent = `${usage.tokens.toLocaleString()} tokens${usage.percent === null ? "" : ` · ${usage.percent}% used`}`
  cost.textContent = `${USD.format(usage.cost)} spent`
}

function setSessionsOpen(open) {
  if (open && state.conversationActionsOpen) setConversationActionsOpen(false)
  if (open && state.changesOpen) setChangesOpen(false)
  if (open && state.agentDrawerOpen) setAgentDrawerOpen(false)
  state.sessionsOpen = open
  document.body.classList.toggle("sessions-open", open)
  updateSessionsView()
}

function updateSessionsView() {
  const overlay = app.querySelector("[data-sessions-overlay]")
  const content = app.querySelector("[data-sessions-content]")
  if (!overlay || !content) return
  overlay.hidden = !state.sessionsOpen
  const instance = instanceFor(state.routeInstanceId)
  const tui = connectedTui(instance)
  const directory = sessionDirectory(instance, tui)
  overlay.querySelector("[data-sessions-summary]").textContent = tui
    ? `${terminalName(instance, tui)} · ${directory}`
    : instanceTitle(instance, true)
  const html = renderSessionDrawer(directory)
  if (state.renderedSessions !== html) {
    content.innerHTML = html
    state.renderedSessions = html
  }
}

function updateChangesView() {
  const button = app.querySelector("[data-open-changes]")
  const overlay = app.querySelector("[data-changes-overlay]")
  const content = app.querySelector("[data-changes-content]")
  if (!button || !overlay || !content) return
  const sessionKey = conversationKey()
  const changes = state.changesSessionId === sessionKey ? state.changes : []
  const uniqueFiles = new Set(changes.flatMap((change) => change.files || []))
  const loading = state.loadingChangesSession === sessionKey
  button.disabled = changes.length === 0
  button.querySelector("[data-changes-menu-summary]").textContent = loading
    ? "Loading…"
    : changes.length
      ? `${changes.length} ${changes.length === 1 ? "turn" : "turns"} · ${uniqueFiles.size} ${uniqueFiles.size === 1 ? "file" : "files"}`
      : "No changes"
  button.setAttribute("aria-label", `Open ${changes.length} session change ${changes.length === 1 ? "turn" : "turns"}`)
  overlay.hidden = !state.changesOpen
  overlay.querySelector("[data-changes-summary]").textContent = `${changes.length} ${changes.length === 1 ? "turn" : "turns"} · ${uniqueFiles.size} ${uniqueFiles.size === 1 ? "file" : "files"}`
  const html = renderChangesDrawer()
  if (state.renderedChanges !== html) {
    content.innerHTML = html
    state.renderedChanges = html
  }
}

function updateNotificationSettingsView() {
  for (const button of app.querySelectorAll("[data-notifications]")) {
    button.classList.toggle("enabled", Boolean(state.notificationSubscription || state.ntfySettings.enabled))
  }
  const slot = app.querySelector("[data-notification-settings]")
  if (!slot) return
  const html = renderNotificationSettings()
  if (state.renderedNotifications === html) return
  const closeFocused = document.activeElement?.matches(".notification-header [data-close-notifications]")
  slot.innerHTML = html
  state.renderedNotifications = html
  if (closeFocused) slot.querySelector(".notification-header [data-close-notifications]")?.focus({ preventScroll: true })
}

function setStopConfirmation(value, restoreFocus = false) {
  state.stopConfirmation = value
  document.body.classList.toggle("stop-confirm-open", Boolean(value))
  updateStopConfirmation()
  if (value) {
    requestAnimationFrame(() => app.querySelector("[data-cancel-stop]:not(.stop-confirm-backdrop)")?.focus())
  } else if (restoreFocus) {
    requestAnimationFrame(() => app.querySelector("[data-stop]")?.focus())
  }
}

function updateStopConfirmation() {
  const overlay = app.querySelector("[data-stop-confirm-overlay]")
  if (!overlay) return
  const pending = state.stopConfirmation
  overlay.hidden = !pending
  if (!pending) return
  const session = sessionFor(pending.instanceId, pending.sessionId)
  overlay.querySelector("[data-stop-confirm-title]").textContent = pending.retrying ? "Stop retrying?" : "Stop this agent?"
  overlay.querySelector("[data-stop-confirm-session]").textContent = titleFor(session)
}

function updateConversation(session) {
  const instance = instanceFor(state.routeInstanceId)
  const status = statusFor(session)
  app.querySelector("[data-session-title]").textContent = titleFor(session)
  const archive = app.querySelector("[data-conversation-actions-menu] [data-archive-session]")
  archive.disabled = !instance?.connected || !isListedSession(session)
  archive.querySelector("span").textContent = session.time?.archived != null ? "Archived" : "Archive session"
  const tui = connectedTui(instance)
  const label = tui ? terminalName(instance, tui) : instanceTitle(instance)
  const meta = app.querySelector("[data-session-meta]")
  meta.title = [tui && `Terminal: ${label}`, `Server: ${instanceTitle(instance, true)}`, session.directory || session.id].filter(Boolean).join(" · ")
  meta.innerHTML = `${tui ? TERMINAL_ICON : SESSION_ICON}<span class="context-label">${esc(label)}</span><span class="context-directory"><bdi dir="ltr">${esc(session.directory || session.id)}</bdi></span>`
  updateConversationUsage(session)
  const badge = app.querySelector("[data-session-status]")
  badge.textContent = status.label
  badge.className = `badge ${status.className}`
  const stop = app.querySelector("[data-stop]")
  const activity = session.status?.type
  const active = status.className !== "attention" && (activity === "busy" || activity === "retry")
  stop.hidden = !active
  stop.classList.toggle("retry", activity === "retry")
  stop.setAttribute("aria-label", activity === "retry" ? "Agent is retrying. Stop current request" : "Agent is working. Stop current request")
  stop.title = activity === "retry" ? "Agent is retrying. Stop current request" : "Agent is working. Stop current request"
  if (!active && state.stopConfirmation?.instanceId === state.routeInstanceId && state.stopConfirmation.sessionId === state.routeSessionId) {
    setStopConfirmation(null)
  } else {
    updateStopConfirmation()
  }
  updateAttachmentView()
  updateDictationButton()
  resizeComposerTextarea()
  updateAgentSelector()
  updateQuickMessagesSheet()
  updateChangesView()
  updateNotificationSettingsView()
  updateSessionsView()
  updateAgentNavigation()

  updateAttention()

  const messages = renderMessages()
  if (state.renderedMessages !== messages) {
    replaceMessageHtml(app.querySelector("[data-messages]"), messages)
    state.renderedMessages = messages
    if (state.followMessages) scrollToLatest()
  }
  updateScrollToLatestButton()

  app.querySelector("[data-toast]").innerHTML = state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ""
}

function updateEmptyConversation() {
  updateAgentNavigation()
  updateNotificationSettingsView()
  app.querySelector("[data-toast]").innerHTML = state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ""
}

function render() {
  if (speechDictation && (state.serverOffline || !sessionFor(state.routeInstanceId, state.routeSessionId))) stopDictation(true)
  if (state.serverOffline) {
    state.agentDrawerOpen = false
    document.body.classList.remove("changes-open", "sessions-open", "agent-drawer-open", "model-open", "quick-messages-open")
    const key = `server-offline:${state.retryingServer}`
    if (state.viewKey !== key) {
      view.innerHTML = renderConversationShell(true, true)
      state.viewKey = key
      state.renderedNotifications = ""
      state.renderedQuickMessages = ""
    }
    updateAgentNavigation()
    return
  }

  const session = sessionFor(state.routeInstanceId, state.routeSessionId)
  if (!session) {
    document.body.classList.remove("changes-open", "sessions-open")
    const key = state.routeSessionId ? scopedKey("missing", state.routeInstanceId, state.routeSessionId) : "conversation-empty"
    if (state.viewKey !== key) {
      view.innerHTML = renderConversationShell(true)
      state.viewKey = key
      state.renderedNotifications = ""
      state.renderedQuickMessages = ""
    }
    updateEmptyConversation()
    return
  }

  const key = scopedKey("conversation", state.routeInstanceId, state.routeSessionId)
  if (state.viewKey !== key) {
    view.innerHTML = renderConversationShell()
    state.viewKey = key
    state.renderedMessages = ""
    state.renderedAttention = ""
    state.renderedAgents = ""
    state.renderedChanges = ""
    state.renderedSessions = ""
    state.renderedNotifications = ""
    state.renderedQuickMessages = ""
    state.attentionRequest = ""
    state.attentionCollapsed = false
    state.followMessages = true
  }
  updateConversation(session)
}

function selectedAnswersFromCard(card) {
  const key = card.dataset.questionKey
  const form = state.snapshot.questions.find((item) => item.instanceId === state.routeInstanceId && item.id === card.dataset.questionId)
  if (!form) throw new Error("This form is no longer pending")
  for (const input of card.querySelectorAll("input")) if (!input.reportValidity()) throw new Error("Check the form fields")
  return formReply(form, state.questionAnswers.get(key) || {})
}

function captureComposerSelection() {
  const textarea = app.querySelector("[data-composer] textarea")
  if (!textarea || document.activeElement !== textarea) return false
  state.composerSelection = {
    sessionKey: conversationKey(),
    start: textarea.selectionStart,
    end: textarea.selectionEnd,
    direction: textarea.selectionDirection,
  }
  return true
}

let composerInsetFrame = 0
function updateComposerInset() {
  cancelAnimationFrame(composerInsetFrame)
  composerInsetFrame = requestAnimationFrame(() => {
    const conversation = app.querySelector(".conversation")
    const composer = app.querySelector(".composer-wrap")
    if (conversation && composer) conversation.style.paddingBottom = `${Math.ceil(composer.getBoundingClientRect().height + 18)}px`
  })
}

function resizeComposerTextarea(textarea = app.querySelector("[data-composer] textarea")) {
  if (!textarea) return
  textarea.style.height = "auto"
  textarea.style.height = `${Math.min(textarea.scrollHeight, 150)}px`
  textarea.scrollTop = textarea.scrollHeight
  updateComposerInset()
}

function renderAttachmentPreviews() {
  const attachments = state.messageAttachments.get(conversationKey()) || []
  return attachments.map((attachment) => `<figure class="attachment-preview">
    <img src="${esc(attachment.url)}" alt="">
    <figcaption>${esc(attachment.filename)}</figcaption>
    <button type="button" data-remove-attachment="${esc(attachment.id)}" aria-label="Remove ${esc(attachment.filename)}" title="Remove image">×</button>
  </figure>`).join("")
}

function updateAttachmentView() {
  const previews = app.querySelector("[data-attachment-previews]")
  const attach = app.querySelector("[data-attach-image]")
  const send = app.querySelector("[data-composer] .send-button")
  if (!previews || !attach || !send) return
  const key = conversationKey()
  const attachments = state.messageAttachments.get(key) || []
  const loading = (state.loadingAttachments.get(key) || 0) > 0
  const sending = state.sendingMessages.has(key)
  const quickSending = state.quickMessageSending === key
  previews.hidden = attachments.length === 0
  previews.innerHTML = renderAttachmentPreviews()
  attach.disabled = loading || sending || quickSending || attachments.length >= MAX_IMAGE_COUNT
  attach.setAttribute("aria-label", loading ? "Images are loading" : attachments.length >= MAX_IMAGE_COUNT ? "Maximum images attached" : "Attach images")
  send.disabled = loading || sending || quickSending
  send.setAttribute("aria-label", loading ? "Images are loading" : sending || quickSending ? "Sending message" : "Send message")
  updateComposerInset()
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read image"))
    reader.onerror = () => reject(new Error(`Could not read ${file.name || "image"}`))
    reader.readAsDataURL(file)
  })
}

function safeImageFilename(file) {
  const extension = { "image/gif": "gif", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[file.type] || "img"
  return (file.name.trim() || `image.${extension}`).replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 255)
}

function draftImageBytes() {
  let total = 0
  for (const attachments of state.messageAttachments.values()) {
    for (const attachment of attachments) total += attachment.size
  }
  return total
}

function setAttachmentLoading(key, loading) {
  const count = state.loadingAttachments.get(key) || 0
  if (loading) state.loadingAttachments.set(key, count + 1)
  else if (count > 1) state.loadingAttachments.set(key, count - 1)
  else state.loadingAttachments.delete(key)
  if (conversationKey() === key) updateAttachmentView()
}

async function addImageFiles(fileList) {
  const key = conversationKey()
  if (!key) return
  const current = state.messageAttachments.get(key) || []
  let count = current.length
  let total = current.reduce((sum, attachment) => sum + attachment.size, 0)
  let draftTotal = draftImageBytes() + state.pendingAttachmentBytes
  let acceptedBytes = 0
  const accepted = []
  const errors = []

  for (const file of fileList) {
    if (!IMAGE_MIME_TYPES.has(file.type)) {
      errors.push(`${file.name || "Image"} is not a supported image type`)
      continue
    }
    if (count >= MAX_IMAGE_COUNT) {
      errors.push(`A message can include at most ${MAX_IMAGE_COUNT} images`)
      break
    }
    if (file.size > MAX_IMAGE_BYTES) {
      errors.push(`${file.name || "Image"} exceeds the 5 MiB limit`)
      continue
    }
    if (total + file.size > MAX_IMAGE_TOTAL_BYTES) {
      errors.push("Images exceed the 10 MiB total limit")
      continue
    }
    if (draftTotal + file.size > MAX_IMAGE_TOTAL_BYTES) {
      errors.push("Image drafts across sessions exceed the 10 MiB limit")
      continue
    }
    accepted.push(file)
    count += 1
    total += file.size
    draftTotal += file.size
    acceptedBytes += file.size
  }

  if (!accepted.length) {
    if (errors.length) showToast(errors[0])
    return
  }
  state.pendingAttachmentBytes += acceptedBytes
  setAttachmentLoading(key, true)
  try {
    const attachments = await Promise.all(accepted.map(async (file) => {
      const url = await readImage(file)
      if (!url.startsWith(`data:${file.type};base64,`)) throw new Error(`Could not encode ${file.name || "image"}`)
      return {
        id: crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`,
        mime: file.type,
        filename: safeImageFilename(file),
        size: file.size,
        url,
      }
    }))
    const latest = state.messageAttachments.get(key) || []
    let latestSize = latest.reduce((sum, attachment) => sum + attachment.size, 0)
    let latestCount = latest.length
    let latestDraftSize = draftImageBytes()
    const available = attachments.filter((attachment) => {
      if (latestCount >= MAX_IMAGE_COUNT || latestSize + attachment.size > MAX_IMAGE_TOTAL_BYTES || latestDraftSize + attachment.size > MAX_IMAGE_TOTAL_BYTES) return false
      latestCount += 1
      latestSize += attachment.size
      latestDraftSize += attachment.size
      return true
    })
    if (available.length < attachments.length) errors.push("Some images could not be added because the attachment limit was reached")
    if (available.length) state.messageAttachments.set(key, [...latest, ...available])
  } catch (error) {
    errors.push(error.message || "Could not read image")
  } finally {
    state.pendingAttachmentBytes = Math.max(0, state.pendingAttachmentBytes - acceptedBytes)
    setAttachmentLoading(key, false)
  }

  if (errors.length) showToast(errors[0])
}

function revealComposer(textarea) {
  if (!textarea?.isConnected) return
  resizeComposerTextarea(textarea)
  window.scrollTo(0, document.documentElement.scrollHeight)
  textarea.scrollIntoView({ block: "nearest" })
}

let composerRevealFrame = 0
let composerRevealTimer = 0
let composerRevealDeadline = 0

function scheduleComposerReveal(textarea) {
  state.followMessages = true
  const reveal = () => {
    if (document.activeElement === textarea && textarea.isConnected) revealComposer(textarea)
  }
  cancelAnimationFrame(composerRevealFrame)
  clearTimeout(composerRevealTimer)
  composerRevealFrame = requestAnimationFrame(reveal)
  composerRevealTimer = setTimeout(reveal, 350)
}

function cancelComposerReveal() {
  composerRevealDeadline = 0
  cancelAnimationFrame(composerRevealFrame)
  clearTimeout(composerRevealTimer)
}

function beginComposerReveal(textarea, shouldReveal = isNearBottom()) {
  if (!shouldReveal) {
    cancelComposerReveal()
    return
  }
  composerRevealDeadline = Date.now() + 1_500
  scheduleComposerReveal(textarea)
}

function revealComposerAfterViewportResize() {
  if (Date.now() > composerRevealDeadline) return
  const textarea = app.querySelector("[data-composer] textarea")
  if (document.activeElement === textarea) scheduleComposerReveal(textarea)
}

function restoreComposerFocus(reveal = false) {
  const selection = state.composerSelection
  state.composerSelection = null
  if (!selection || selection.sessionKey !== conversationKey()) return
  const textarea = app.querySelector("[data-composer] textarea")
  if (!textarea) return
  textarea.focus({ preventScroll: !reveal })
  textarea.setSelectionRange(selection.start, selection.end, selection.direction)
  resizeComposerTextarea(textarea)
  try { navigator.virtualKeyboard?.show() } catch {}
  if (!reveal) return
  beginComposerReveal(textarea)
}

let speechDictation = null
let hexSupported = false
let dictationSupportTimer

function speechRecognitionConstructor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition
}

async function checkDictationSupport() {
  hexSupported = await hexAvailable()
  updateDictationButton()
}

function updateDictationButton() {
  const button = app.querySelector("[data-dictate]")
  if (!button) return
  const active = speechDictation?.key === conversationKey()
  button.hidden = !active && !hexSupported && !speechRecognitionConstructor()
  button.classList.toggle("recording", active)
  button.setAttribute("aria-pressed", String(active))
  button.setAttribute("aria-label", active ? "Stop dictation" : "Start dictation")
  button.title = active ? "Stop dictation" : "Start dictation"
}

function stopDictation(abort = false) {
  const current = speechDictation
  if (!current) return
  if (abort) {
    speechDictation = null
    current.aborted = true
    try { current.recognition.abort() } catch {}
    updateDictationButton()
    return
  }
  try { current.recognition.stop() } catch {}
}

function concatSpeechTranscripts(...parts) {
  return parts.map((part) => part.trim()).filter(Boolean).join(" ")
}

function applyDictationTranscript(current) {
  const transcript = concatSpeechTranscripts(current.finalTranscript, current.interimTranscript)
  const before = current.prefix && transcript && !/\s$/.test(current.prefix) ? " " : ""
  const after = current.suffix && transcript && !/^\s|^[,.;!?]/.test(current.suffix) ? " " : ""
  current.textarea.value = `${current.prefix}${before}${transcript}${after}${current.suffix}`
  current.value = current.textarea.value
  const cursor = current.prefix.length + before.length + transcript.length
  current.textarea.setSelectionRange(cursor, cursor)
  resizeComposerTextarea(current.textarea)
  current.textarea.dispatchEvent(new Event("input", { bubbles: true }))
}

async function startDictation() {
  const Recognition = speechRecognitionConstructor()
  const textarea = app.querySelector("[data-composer] textarea")
  if (!textarea || textarea.readOnly || speechDictation) return
  const end = textarea.value.length
  const android = /Android/i.test(navigator.userAgent)
  const current = {
    key: conversationKey(),
    textarea,
    prefix: textarea.value,
    value: textarea.value,
    suffix: "",
    finalTranscript: "",
    interimTranscript: "",
    previousResultWasFinalOnly: false,
    aborted: false,
  }
  speechDictation = current
  textarea.focus({ preventScroll: true })
  textarea.setSelectionRange(end, end)
  beginComposerReveal(textarea)
  updateDictationButton()

  function onend(message) {
    if (speechDictation !== current) return
    speechDictation = null
    updateDictationButton()
    if (message) showToast(message)
  }

  if (canRecordAudio()) {
    current.recognition = new HexRecorder({
      ontext(text) {
        if (speechDictation !== current || !textarea.isConnected || current.key !== conversationKey()) return
        current.finalTranscript = text
        applyDictationTranscript(current)
      },
      onend,
    })
    const handled = await current.recognition.start()
    if (handled || speechDictation !== current) return
  }
  if (!Recognition) return onend("Dictation unavailable")
  let recognition
  try {
    recognition = current.recognition = new Recognition()
  } catch {
    return onend("Could not start dictation")
  }
  recognition.continuous = !android
  recognition.interimResults = true
  recognition.maxAlternatives = 1
  recognition.lang = navigator.language || "en-US"
  recognition.onresult = (event) => {
    if (speechDictation !== current) return
    if (!textarea.isConnected || current.key !== conversationKey()) return stopDictation(true)
    let finalTranscript = ""
    let interimTranscript = ""
    const firstChanged = event.resultIndex ?? Math.max(0, event.results.length - 1)
    for (let index = firstChanged; index < event.results.length; index += 1) {
      const result = event.results[index]
      const transcript = result[0]?.transcript?.trim()
      if (!transcript) continue
      const isFinal = result.isFinal && (!android || result[0].confidence > 0)
      if (isFinal) finalTranscript = concatSpeechTranscripts(finalTranscript, transcript)
      else interimTranscript = concatSpeechTranscripts(interimTranscript, transcript)
    }
    const finalOnly = !interimTranscript && Boolean(finalTranscript)
    if (finalOnly && current.previousResultWasFinalOnly) return
    current.previousResultWasFinalOnly = finalOnly
    current.finalTranscript = concatSpeechTranscripts(current.finalTranscript, finalTranscript)
    current.interimTranscript = interimTranscript
    applyDictationTranscript(current)
  }
  recognition.onerror = (event) => {
    if (current.aborted || event.error === "aborted") return
    const message = event.error === "not-allowed" || event.error === "service-not-allowed"
      ? "Microphone permission was denied"
      : event.error === "no-speech" ? "No speech detected" : `Dictation failed: ${event.error}`
    showToast(message)
  }
  recognition.onend = () => onend()
  try {
    recognition.start()
  } catch (error) {
    onend(error.message || "Could not start dictation")
  }
}

let agentSwipe = null

function finishAgentSwipe(open) {
  if (!agentSwipe) return
  const overlay = app.querySelector("[data-agent-drawer-overlay]")
  const drawer = overlay?.querySelector(".agent-drawer")
  const backdrop = overlay?.querySelector(".agent-drawer-backdrop")
  overlay?.classList.remove("dragging")
  drawer?.style.removeProperty("transform")
  backdrop?.style.removeProperty("opacity")
  agentSwipe = null
  if (open !== state.agentDrawerOpen) setAgentDrawerOpen(open)
  else if (!open && overlay) {
    overlay.hidden = true
    document.body.classList.remove("agent-drawer-open")
  }
}

app.addEventListener("pointerdown", (event) => {
  const edge = event.target.closest("[data-agent-swipe-edge]")
  const overlay = event.target.closest("[data-agent-drawer-overlay]")
  if (!event.isPrimary || !["touch", "pen"].includes(event.pointerType)) return
  if (event.target.closest("[data-session-search]")) return
  const tabs = event.target.closest(".drawer-tabs")
  if (tabs) {
    agentSwipe = { mode: "tabs", tabs, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY }
    return
  }
  if (desktop.matches) return
  const mode = state.agentDrawerOpen && overlay ? "close" : "open"
  if (mode === "open" && (!edge || !state.routeSessionId || state.agentDrawerOpen || state.changesOpen || state.sessionsOpen)) return
  if (mode === "close" && !overlay) return
  agentSwipe = { mode, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, startedAt: performance.now(), active: false, width: 0, dx: 0 }
})

app.addEventListener("pointermove", (event) => {
  if (!agentSwipe || event.pointerId !== agentSwipe.pointerId) return
  if (agentSwipe.mode === "tabs") {
    // Capture on the tab strip so a swipe doesn't also click the starting tab.
    if (agentSwipe.tabs.isConnected && Math.abs(event.clientX - agentSwipe.startX) > 10) agentSwipe.tabs.setPointerCapture(event.pointerId)
    return
  }
  const dx = Math.max(0, agentSwipe.mode === "open" ? event.clientX - agentSwipe.startX : agentSwipe.startX - event.clientX)
  const dy = Math.abs(event.clientY - agentSwipe.startY)
  agentSwipe.dx = dx
  if (!agentSwipe.active) {
    if (dy > 12 && dy > dx) return finishAgentSwipe(agentSwipe.mode === "close")
    if (dx < 10 || dx < dy * 1.25) return
    agentSwipe.active = true
    updateAgentNavigation()
    const overlay = app.querySelector("[data-agent-drawer-overlay]")
    const drawer = overlay?.querySelector(".agent-drawer")
    if (!overlay || !drawer) return finishAgentSwipe(false)
    overlay.hidden = false
    overlay.classList.add("dragging")
    document.body.classList.add("agent-drawer-open")
    agentSwipe.width = drawer.getBoundingClientRect().width
  }
  const overlay = app.querySelector("[data-agent-drawer-overlay]")
  const drawer = overlay?.querySelector(".agent-drawer")
  const backdrop = overlay?.querySelector(".agent-drawer-backdrop")
  const progress = Math.min(1, dx / agentSwipe.width)
  const offset = agentSwipe.mode === "open" ? Math.min(0, dx - agentSwipe.width) : -Math.min(dx, agentSwipe.width)
  drawer?.style.setProperty("transform", `translateX(${offset}px)`)
  backdrop?.style.setProperty("opacity", String(agentSwipe.mode === "open" ? progress : 1 - progress))
})

app.addEventListener("pointerup", (event) => {
  if (!agentSwipe || event.pointerId !== agentSwipe.pointerId) return
  if (agentSwipe.mode === "tabs") {
    const dx = event.clientX - agentSwipe.startX
    const dy = event.clientY - agentSwipe.startY
    agentSwipe = null
    if (Math.abs(dx) >= 32 && Math.abs(dx) > Math.abs(dy)) selectDrawerTab(dx < 0 ? "sessions" : "terminals")
    return
  }
  const elapsed = Math.max(1, performance.now() - agentSwipe.startedAt)
  const distance = agentSwipe.mode === "close" ? agentSwipe.width * 0.15 : agentSwipe.width * 0.3
  const crossedThreshold = agentSwipe.active && (agentSwipe.dx >= distance || (agentSwipe.dx >= 32 && agentSwipe.dx / elapsed >= 0.35))
  const open = agentSwipe.mode === "open" ? crossedThreshold : !crossedThreshold
  finishAgentSwipe(open)
})

app.addEventListener("pointercancel", (event) => {
  if (agentSwipe?.pointerId !== event.pointerId) return
  if (agentSwipe.mode === "tabs") agentSwipe = null
  else finishAgentSwipe(agentSwipe.mode === "close")
})

function openSessionCard(instanceId, sessionId, terminalId) {
  if (state.switchingSessionId || state.creatingSession) return
  if (terminalId) {
    const tui = connectedTerminal(instanceFor(instanceId), terminalId)
    if (!tui || terminalRootId(tui, state.sessionsById, instanceId) !== sessionId) return
  }
  followTerminal(instanceId, terminalId)
  if (!navigateTo(instanceId, sessionId)) render()
}

async function switchSession(sessionId) {
  const instanceId = state.routeInstanceId
  if (!instanceId || !sessionId || state.switchingSessionId || state.creatingSession) return
  const instance = instanceFor(instanceId)
  const tui = connectedTui(instance)
  const selection = tui && !isSessionInTui(instance, sessionId) ? { instanceId, sessionId, routeSequence: tui.routeSequence } : null
  followTerminal(instanceId, tui?.instanceNonce, selection)
  const stillHere = navigationGuard()
  state.switchingSessionId = sessionId
  updateSessionsView()
  try {
    if (selection) await api(sessionApiPath(instanceId, sessionId, "select"), { method: "POST", body: JSON.stringify({ terminalId: tui.instanceNonce }) })
    if (!stillHere() || (selection && state.pendingTuiSelection !== selection)) return
    setSessionsOpen(false)
    if (!navigateTo(instanceId, sessionId)) render()
  } catch (error) {
    if (state.pendingTuiSelection === selection) state.pendingTuiSelection = null
    if (stillHere()) showToast(error.message)
  } finally {
    if (state.switchingSessionId === sessionId) state.switchingSessionId = ""
    updateSessionsView()
  }
}

function openArchiveDialog(button) {
  const { instanceId, archiveSession: sessionId } = button.dataset
  const instance = instanceFor(instanceId)
  const session = sessionFor(instanceId, sessionId)
  if (!instance?.connected || !session || !isListedSession(session)) return
  if (state.conversationActionsOpen) setConversationActionsOpen(false, true)
  const dialog = app.querySelector("[data-archive-dialog]")
  dialog.dataset.instanceId = instanceId
  dialog.dataset.sessionId = sessionId
  dialog.dataset.sidebar = String(Boolean(button.closest(".agent-drawer")))
  dialog.querySelector("#archive-session").textContent = titleFor(session)
  dialog.querySelector("#archive-server").textContent = [instanceTitle(instance, true), session.directory].filter(Boolean).join(" · ")
  dialog.querySelector('[role="alert"]').textContent = ""
  dialog.showModal()
}

async function archiveSession(form) {
  const dialog = form.closest("dialog")
  const { instanceId, sessionId } = dialog.dataset
  const actions = form.querySelector("fieldset")
  if (actions.disabled) return
  const submit = form.querySelector('[type="submit"]')
  const errorBox = form.querySelector('[role="alert"]')
  actions.disabled = true
  submit.textContent = "Archiving…"
  errorBox.textContent = ""
  try {
    await api(sessionApiPath(instanceId, sessionId, "archive"), { method: "POST" })
    if (sessionFor(instanceId, sessionId)?.time?.archived == null) await loadSnapshot("/api/state")
    if (!dialog.isConnected) return
    dialog.close()
    if (dialog.dataset.sidebar === "true") {
      const focus = app.querySelector(`[data-toggle-server="${CSS.escape(instanceId)}"]`) || app.querySelector("[data-session-search]")
      focus.focus({ preventScroll: true })
    }
    showToast("Session archived")
  } catch (error) {
    errorBox.textContent = error.message
  } finally {
    actions.disabled = false
    submit.textContent = "Archive"
  }
}

function openNewSession(serverId) {
  if (state.creatingSession || state.switchingSessionId) return
  const instance = instanceFor(serverId || state.routeInstanceId)
  if (!instance?.connected) return showToast("Server unavailable")
  // Only the conversation menu can create a session in the selected terminal.
  const tui = serverId ? null : connectedTui(instance)
  const dialog = app.querySelector("[data-create-dialog]")
  const form = dialog.querySelector("form")
  const terminal = form.querySelector("[data-create-terminal]")
  form.dataset.terminalId = tui?.instanceNonce || ""
  terminal.hidden = !tui
  terminal.innerHTML = tui ? `${TERMINAL_ICON}${esc(terminalName(instance, tui))}` : ""
  const { server, directory } = form.elements
  server.innerHTML = state.snapshot.instances.map((item) =>
    `<option value="${esc(item.id)}" ${item.connected ? "" : "disabled"}>${esc(instanceTitle(item, true))}</option>`
  ).join("")
  server.value = instance.id
  server.disabled = directory.readOnly = Boolean(tui)
  form.querySelector('[role="alert"]').textContent = ""
  if (tui) {
    directory.value = sessionDirectory(instance, tui)
    if (!directory.value) return showToast("Terminal directory unavailable")
    form.querySelector("[data-directory-choices]").innerHTML = ""
  } else {
    updateDirectoryChoices(form)
  }
  dialog.showModal()
}

function updateDirectoryChoices(form, reset = true) {
  const instance = instanceFor(form.elements.server.value)
  const current = sessionFor(state.routeInstanceId, state.routeSessionId)
  const preferred = sessionDirectory(instance, connectedTui(instance)) || state.serverPreferences.get(instance?.id)?.directory
  const { directory, choices } = instance
    ? newSessionDirectories(instance, state.snapshot.sessions, current, preferred)
    : { directory: "", choices: [] }
  if (reset) {
    form.elements.directory.value = directory
    form.querySelector('[role="alert"]').textContent = ""
  }
  const list = form.querySelector("[data-directory-choices]")
  const html = choices.length
    ? `<h3>Recent directories</h3>${choices.map((path) =>
      `<button type="button" data-directory="${esc(path)}">${esc(path)}</button>`).join("")}`
    : ""
  if (list.innerHTML !== html) list.innerHTML = html
}

async function createAndOpenSession(form) {
  if (state.creatingSession || state.switchingSessionId) return
  const instanceId = form.elements.server.value
  const directory = form.elements.directory.value.trim()
  const instance = instanceFor(instanceId)
  const errorBox = form.querySelector('[role="alert"]')
  if (!instance?.connected) {
    errorBox.textContent = "Server unavailable."
    return
  }
  const terminalId = form.dataset.terminalId
  const tui = terminalId ? connectedTui(instance) : null
  if (terminalId && (tui?.instanceNonce !== terminalId || sessionDirectory(instance, tui) !== directory)) {
    errorBox.textContent = "The terminal changed. Reopen New session."
    return
  }
  if (!/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(directory) || /[\r\n]/.test(directory)) {
    errorBox.textContent = "Enter an absolute directory path."
    form.elements.directory.focus()
    return
  }
  const stillHere = navigationGuard()
  const dialog = form.closest("dialog")
  const submit = form.querySelector('[type="submit"]')
  errorBox.textContent = ""
  state.creatingSession = true
  form.querySelector("fieldset").disabled = true
  submit.textContent = "Creating…"
  try {
    const session = await api(`/api/instances/${encodeURIComponent(instanceId)}/sessions`, {
      method: "POST",
      body: JSON.stringify({ directory, terminalId: tui?.instanceNonce }),
    })
    if (!tui) saveServerPreference(instanceId, { directory: session.directory || directory })
    if (!stillHere() || !dialog.isConnected) return
    if (!sessionFor(instanceId, session.id)) {
      const created = { ...session, instanceId }
      state.sessionsById.set(sessionKey(instanceId, session.id), created)
      state.snapshot.sessions.unshift(created)
    }
    const selection = tui ? { instanceId, sessionId: session.id, routeSequence: tui.routeSequence } : null
    // A terminal report can arrive before the POST completes.
    followTerminal(instanceId, tui?.instanceNonce, selection)
    dialog.close()
    if (state.agentDrawerOpen) setAgentDrawerOpen(false)
    else setSessionsOpen(false)
    if (selection && !selectionPending(connectedTui(instanceFor(instanceId)), selection)) {
      if (!reconcileTuiRoute()) render()
      return
    }
    navigateTo(instanceId, session.id)
  } catch (error) {
    if (stillHere()) errorBox.textContent = error.message
  } finally {
    state.creatingSession = false
    form.querySelector("fieldset").disabled = false
    submit.textContent = "Create session"
    updateAgentNavigation()
    updateSessionsView()
  }
}

let sendHold = null
let suppressSendClickUntil = 0

function cancelSendHold(pointerId) {
  if (!sendHold || (pointerId !== undefined && sendHold.pointerId !== pointerId)) return
  clearTimeout(sendHold.timer)
  sendHold = null
}

app.addEventListener("pointerdown", (event) => {
  const button = event.target.closest("[data-send-message]")
  if (!button || !event.isPrimary || button.disabled) return
  cancelSendHold()
  const hold = {
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    timer: 0,
  }
  hold.timer = setTimeout(() => {
    if (sendHold !== hold || !button.isConnected || button.disabled) return
    suppressSendClickUntil = performance.now() + 1_000
    const textarea = app.querySelector("[data-composer] textarea")
    const hasDraft = Boolean(textarea?.value || (state.messageAttachments.get(conversationKey()) || []).length)
    setQuickMessagesOpen(true, hasDraft)
    requestAnimationFrame(() => app.querySelector("[data-send-quick-message]:not(:disabled), [data-open-quick-message-settings], [data-close-quick-messages]:not(.quick-message-backdrop)")?.focus())
  }, 550)
  sendHold = hold
})

app.addEventListener("pointermove", (event) => {
  if (!sendHold || sendHold.pointerId !== event.pointerId) return
  if (Math.hypot(event.clientX - sendHold.x, event.clientY - sendHold.y) > 10) cancelSendHold(event.pointerId)
})

app.addEventListener("pointerup", (event) => cancelSendHold(event.pointerId))
app.addEventListener("pointercancel", (event) => cancelSendHold(event.pointerId))
app.addEventListener("contextmenu", (event) => {
  if (event.target.closest("[data-send-message]")) event.preventDefault()
})

app.addEventListener("pointerdown", (event) => {
  const textarea = event.target.closest("[data-composer] textarea")
  if (textarea) beginComposerReveal(textarea)
  const control = event.target.closest("[data-agent-select], [data-cycle-agent], [data-variant-select]")
  if (!control) return
  const hadComposerFocus = captureComposerSelection()
  if (hadComposerFocus && control.hasAttribute("data-cycle-agent")) event.preventDefault()
})

app.addEventListener("focusin", (event) => {
  const textarea = event.target.closest("[data-composer] textarea")
  if (!textarea) return
  if (Date.now() <= composerRevealDeadline) scheduleComposerReveal(textarea)
  else beginComposerReveal(textarea)
})

app.addEventListener("input", (event) => {
  const input = event.target
  const quickMessageEditor = input.closest("[data-quick-message-editor]")
  if (quickMessageEditor && ["name", "message", "mode"].includes(input.name)) {
    if (state.quickMessageEditor) state.quickMessageEditor[input.name] = input.value
    if (input.name === "mode") input.dataset.mode = input.value
    return
  }
  if (input.matches("[data-composer] textarea")) {
    if (speechDictation?.textarea === input && speechDictation.value !== input.value) stopDictation(true)
    resizeComposerTextarea(input)
    const key = conversationKey()
    if (input.value) state.messageDrafts.set(key, input.value)
    else state.messageDrafts.delete(key)
    persistDrafts()
    return
  }

  if (input.matches("[data-custom-answer]")) {
    const card = input.closest("[data-question-id]")
    const group = input.closest("[data-field-key]")
    if (!card || !group) return
    const key = card.dataset.questionKey
    const fieldKey = group.dataset.fieldKey
    const answers = state.questionAnswers.get(key) || {}
    const form = state.snapshot.questions.find((item) => item.instanceId === state.routeInstanceId && item.id === card.dataset.questionId)
    const before = JSON.stringify(activeFormFields(form, answers).map((field) => field.key))
    const options = [...group.querySelectorAll("[data-answer-option]")].map((button) => button.dataset.answerOption)
    if (group.dataset.fieldType === "multiselect") {
      const selected = (answers[fieldKey] || []).filter((answer) => options.includes(answer))
      answers[fieldKey] = input.value ? [...selected, input.value] : selected
    } else answers[fieldKey] = input.type === "number" && input.value !== "" ? Number(input.value) : input.value
    state.questionAnswers.set(key, answers)
    persistDrafts()
    if (before !== JSON.stringify(activeFormFields(form, answers).map((field) => field.key))) {
      state.renderedAttention = ""
      updateAttention()
    }
  }
})

app.addEventListener("paste", (event) => {
  if (!event.target.closest("[data-composer] textarea")) return
  const files = [...(event.clipboardData?.items || [])]
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter(Boolean)
  if (!files.length) return
  addImageFiles(files)
})

function onDetailsToggle(details) {
  const action = details.open ? "add" : "delete"
  if (details.matches("details.activity-group")) {
    for (const item of details.querySelectorAll(":scope > .message-parts > [data-part-key]")) state.expandedActivity[action](item.dataset.partKey)
  } else if (details.matches("details[data-part-key]")) {
    state.expandedParts[action](details.dataset.partKey)
  } else return
  if (details.open) {
    state.followMessages = false
    if (details.dataset.diffMessage) loadDiff(details.dataset.diffMessage)
  } else {
    state.followMessages = isNearBottom()
  }
  updateScrollToLatestButton()
}

// A live update can replace the details element before its queued toggle event fires.
new MutationObserver((changes) => {
  for (const { target } of changes) onDetailsToggle(target)
}).observe(app, { subtree: true, attributeFilter: ["open"] })

app.addEventListener("keydown", (event) => {
  if (event.target.closest("dialog")) return
  if (state.agentDrawerOpen && event.key === "Tab") {
    const controls = [...app.querySelectorAll(".agent-drawer :is(button, input, select):not(:disabled, [tabindex='-1'])")]
      .filter((control) => !control.closest("[hidden]"))
    const start = event.shiftKey ? controls.at(-1) : controls[0]
    const end = event.shiftKey ? controls[0] : controls.at(-1)
    if (start && (document.activeElement === end || !controls.includes(document.activeElement))) {
      event.preventDefault()
      start.focus()
    }
    return
  }
  const tab = event.target.closest("[data-drawer-tab]")
  if (tab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    event.preventDefault()
    const first = event.key === "Home" || (event.key !== "End" && tab.dataset.drawerTab === "sessions")
    selectDrawerTab(first ? "terminals" : "sessions")
    return
  }
  if (event.key === "Escape" && state.quickMessagesOpen) {
    event.preventDefault()
    setQuickMessagesOpen(false)
    app.querySelector("[data-composer] .send-button")?.focus()
    return
  }
  if (state.quickMessagesOpen && event.key === "Tab") {
    const controls = [...app.querySelectorAll("[data-quick-message-overlay] button:not(:disabled)")]
    if (!controls.length) return
    const next = event.shiftKey ? controls.at(-1) : controls[0]
    if (!controls.includes(document.activeElement) || (event.shiftKey && document.activeElement === controls[0]) || (!event.shiftKey && document.activeElement === controls.at(-1))) {
      event.preventDefault()
      next.focus()
    }
    return
  }
  if (event.key === "Escape" && state.modelPickerOpen) {
    event.preventDefault()
    setModelPickerOpen(false)
    return
  }
  if (state.stopConfirmation && event.key === "Escape") {
    event.preventDefault()
    setStopConfirmation(null, true)
    return
  }
  if (state.stopConfirmation && event.key === "Tab") {
    const controls = [...app.querySelectorAll("[data-stop-confirm-overlay] .stop-confirm-actions button:not(:disabled)")]
    if (!controls.length) return
    const next = event.shiftKey ? controls.at(-1) : controls[0]
    if (!controls.includes(document.activeElement) || (event.shiftKey && document.activeElement === controls[0]) || (!event.shiftKey && document.activeElement === controls.at(-1))) {
      event.preventDefault()
      next.focus()
    }
    return
  }
  if (event.key === "Escape" && state.notificationsOpen) {
    event.preventDefault()
    closeSettings()
    return
  }
  if (state.conversationActionsOpen && event.key === "Escape") {
    event.preventDefault()
    setConversationActionsOpen(false, true)
    return
  }
  if (state.conversationActionsOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
    const items = [...app.querySelectorAll("[data-conversation-actions-menu] [role=menuitem]:not(:disabled)")]
    if (!items.length) return
    event.preventDefault()
    const current = items.indexOf(document.activeElement)
    const offset = event.key === "ArrowDown" ? 1 : -1
    items[(current + offset + items.length) % items.length].focus()
    return
  }
  if (event.key === "Escape" && state.changesOpen) {
    event.preventDefault()
    setChangesOpen(false)
    return
  }
  if (event.key === "Escape" && state.sessionsOpen) {
    event.preventDefault()
    setSessionsOpen(false)
    return
  }
  if (event.key === "Escape" && state.agentDrawerOpen) {
    event.preventDefault()
    setAgentDrawerOpen(false)
    return
  }
  const textarea = event.target.closest("[data-composer] textarea")
  if (!textarea || event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  textarea.form.requestSubmit()
})

app.addEventListener("cancel", (event) => {
  if (state.creatingSession && event.target.matches("[data-create-dialog]")) event.preventDefault()
  if (event.target.matches("[data-archive-dialog]") && event.target.querySelector("fieldset").disabled) event.preventDefault()
}, true)

app.addEventListener("change", (event) => {
  if (event.target.matches("[data-create-form] select")) {
    updateDirectoryChoices(event.target.form)
    return
  }
  const imageInput = event.target.closest("[data-image-input]")
  if (imageInput) {
    addImageFiles([...imageInput.files])
    imageInput.value = ""
    return
  }
  const browserPreference = event.target.closest("[data-browser-notification-preference]")
  if (browserPreference) {
    state.notificationPreferences[browserPreference.dataset.browserNotificationPreference] = browserPreference.checked
    saveNotificationPreferences()
    return
  }
  const ntfyPreference = event.target.closest("[data-ntfy-notification-preference]")
  if (ntfyPreference) {
    saveNtfySettings({ preferences: { [ntfyPreference.dataset.ntfyNotificationPreference]: ntfyPreference.checked } })
    return
  }
  const agentSort = event.target.closest("[data-agent-sort]")
  if (agentSort) {
    state.agentSort = agentSort.value
    persistAgentSort()
    state.renderedAgentNavigation = ""
    render()
    return
  }
  if (event.target.matches("[data-variant-select]")) {
    const ref = currentModel()
    if (ref) selectModel(ref.providerID, ref.modelID, event.target.value)
    restoreComposerFocus(true)
    return
  }
  const select = event.target.closest("[data-agent-select]")
  if (!select || !select.value) return
  switchAgent(select.value)
  restoreComposerFocus(true)
})

app.addEventListener("input", (event) => {
  if (event.target.matches("[data-session-search]")) {
    updateSessionFilter()
    return
  }
  const search = event.target.closest("[data-model-search]")
  if (!search) return
  state.modelQuery = search.value
  updateModelSheet()
})

app.addEventListener("click", async (event) => {
  if (state.conversationActionsOpen && !event.target.closest("[data-conversation-actions]")) setConversationActionsOpen(false)
  const target = event.target.closest("button")
  if (!target) return

  if (target.hasAttribute("data-send-message") && performance.now() < suppressSendClickUntil) {
    event.preventDefault()
    suppressSendClickUntil = 0
    return
  }

  if (target.hasAttribute("data-toggle-conversation-actions")) {
    setConversationActionsOpen(!state.conversationActionsOpen)
    return
  }

  if (target.matches(".diagram-preview")) {
    openDiagram(view, target.closest(".mermaid-diagram"))
    return
  }
  if (target.hasAttribute("data-cancel-dialog")) {
    target.closest("dialog").close()
    return
  }
  if (target.hasAttribute("data-toggle-archived")) {
    state.showArchived = !state.showArchived
    updateSessionFilter()
    return
  }
  if (target.dataset.archiveSession) {
    openArchiveDialog(target)
    return
  }
  if (target.dataset.renameServer) {
    const instance = instanceFor(target.dataset.renameServer)
    if (instance) openServerNameEditor(instance)
    return
  }
  if (target.dataset.drawerTab) {
    selectDrawerTab(target.dataset.drawerTab)
    return
  }
  if (target.dataset.toggleGroup) {
    const key = target.dataset.toggleGroup
    if (state.collapsedGroups.has(key)) state.collapsedGroups.delete(key)
    else state.collapsedGroups.add(key)
    try { localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...state.collapsedGroups])) } catch {}
    updateAgentNavigation()
    app.querySelector(`[data-toggle-group="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" })
    return
  }
  if (target.dataset.toggleServer || target.dataset.moreSessions) {
    const id = target.dataset.toggleServer || target.dataset.moreSessions
    const filtered = state.showArchived || app.querySelector("[data-session-search]").value.trim()
    if (target.dataset.moreSessions) {
      const pages = filtered ? state.searchPages : state.sessionPages
      pages.set(id, { limit: Number(target.dataset.limit) + 25 })
    } else {
      const expanded = target.getAttribute("aria-expanded") !== "true"
      if (filtered) state.searchPages.set(id, { ...state.searchPages.get(id), searchExpanded: expanded })
      else saveServerPreference(id, { expanded })
    }
    updateAgentNavigation()
    if (target.dataset.toggleServer) app.querySelector(`[data-toggle-server="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" })
    return
  }
  if (target.dataset.openSession) {
    const instanceId = target.dataset.instanceId
    const sessionId = target.dataset.openSession
    if (state.agentDrawerOpen) setAgentDrawerOpen(false)
    openSessionCard(instanceId, sessionId, target.dataset.terminalId)
    return
  }
  if (target.hasAttribute("data-scroll-latest")) {
    jumpToLatest()
    return
  }
  if (target.hasAttribute("data-cancel-stop")) {
    setStopConfirmation(null, true)
    return
  }
  if (target.hasAttribute("data-confirm-stop")) {
    const pending = state.stopConfirmation
    if (!pending) return
    target.disabled = true
    target.textContent = "Stopping…"
    try {
      await api(sessionApiPath(pending.instanceId, pending.sessionId, "abort"), { method: "POST" })
      setStopConfirmation(null)
      showToast("Stop sent")
    } catch (error) {
      showToast(error.message)
      if (target.isConnected) {
        target.disabled = false
        target.textContent = "Stop agent"
      }
    }
    return
  }
  if (target.hasAttribute("data-open-agents")) {
    if (state.serverOffline) return
    setAgentDrawerOpen(true)
    return
  }
  if (target.hasAttribute("data-close-agents")) {
    setAgentDrawerOpen(false)
    return
  }
  if (target.hasAttribute("data-dictate")) {
    if (speechDictation) stopDictation()
    else startDictation()
    return
  }
  if (target.hasAttribute("data-attach-image")) {
    if (!supportsImages(catalogModel())) {
      showToast("This model does not support image attachments.")
      return
    }
    app.querySelector("[data-image-input]")?.click()
    return
  }
  if (target.hasAttribute("data-open-models")) {
    setModelPickerOpen(true)
    requestAnimationFrame(() => app.querySelector("[data-model-search]")?.focus())
    return
  }
  if (target.hasAttribute("data-close-models")) {
    setModelPickerOpen(false)
    return
  }
  if (target.hasAttribute("data-close-quick-messages")) {
    setQuickMessagesOpen(false)
    app.querySelector("[data-composer] .send-button")?.focus()
    return
  }
  if (target.dataset.sendQuickMessage !== undefined) {
    await sendQuickMessage(Number(target.dataset.sendQuickMessage))
    return
  }
  if (target.hasAttribute("data-open-quick-message-settings")) {
    setQuickMessagesOpen(false)
    state.notificationsOpen = true
    state.renderedNotifications = ""
    render()
    loadNotificationSettings()
    requestAnimationFrame(() => app.querySelector("[data-add-quick-message]")?.focus())
    return
  }
  if (target.dataset.modelProvider && target.dataset.modelId) {
    selectModel(target.dataset.modelProvider, target.dataset.modelId)
    return
  }
  if (target.dataset.removeAttachment) {
    const key = conversationKey()
    const attachments = (state.messageAttachments.get(key) || []).filter((attachment) => attachment.id !== target.dataset.removeAttachment)
    if (attachments.length) state.messageAttachments.set(key, attachments)
    else state.messageAttachments.delete(key)
    updateAttachmentView()
    return
  }
  if (target.hasAttribute("data-back")) {
    followTerminal()
    navigateTo()
    return
  }
  if (target.hasAttribute("data-refresh")) {
    target.classList.remove("refreshing")
    void target.offsetWidth
    target.classList.add("refreshing")
    target.addEventListener("animationend", () => target.classList.remove("refreshing"), { once: true })
    try { await loadSnapshot("/api/refresh", { method: "POST" }) } catch (error) { showToast(error.message) }
    return
  }
  if (target.hasAttribute("data-retry-server")) {
    state.retryingServer = true
    render()
    try {
      await loadState()
    } finally {
      state.retryingServer = false
      render()
    }
    return
  }
  if (target.hasAttribute("data-notifications")) {
    if (state.agentDrawerOpen) setAgentDrawerOpen(false)
    state.notificationsOpen = true
    render()
    loadNotificationSettings()
    requestAnimationFrame(() => app.querySelector(".notification-header [data-close-notifications]")?.focus())
    return
  }
  if (target.hasAttribute("data-close-notifications")) {
    closeSettings()
    return
  }
  if (target.hasAttribute("data-enable-notifications")) {
    await enableNotifications()
    return
  }
  if (target.hasAttribute("data-disable-notifications")) {
    await disableNotifications()
    return
  }
  if (target.hasAttribute("data-toggle-ntfy")) {
    await saveNtfySettings({ enabled: !state.ntfySettings.enabled })
    return
  }
  if (target.hasAttribute("data-add-quick-message")) {
    state.quickMessageEditor = { index: -1, name: "", message: "", mode: selectedAgent() || "" }
    state.renderedNotifications = ""
    render()
    requestAnimationFrame(() => app.querySelector("[data-quick-message-editor] [name=name]")?.focus())
    return
  }
  if (target.hasAttribute("data-edit-quick-message")) {
    const index = Number(target.dataset.quickMessageIndex)
    const item = state.quickMessages[index]
    if (!item) return
    state.quickMessageEditor = { index, ...item }
    state.renderedNotifications = ""
    render()
    requestAnimationFrame(() => app.querySelector("[data-quick-message-editor] [name=name]")?.focus())
    return
  }
  if (target.hasAttribute("data-cancel-quick-message")) {
    state.quickMessageEditor = null
    state.renderedNotifications = ""
    render()
    requestAnimationFrame(() => app.querySelector("[data-add-quick-message]")?.focus())
    return
  }
  if (target.hasAttribute("data-remove-quick-message")) {
    const index = Number(target.dataset.quickMessageIndex)
    const previous = state.quickMessages
    state.quickMessages = previous.filter((_, itemIndex) => itemIndex !== index)
    if (!persistQuickMessages()) {
      state.quickMessages = previous
      showToast("Quick message could not be deleted.")
      return
    }
    if (state.quickMessageEditor?.index === index) state.quickMessageEditor = null
    else if (state.quickMessageEditor?.index > index) state.quickMessageEditor.index -= 1
    state.renderedQuickMessages = ""
    state.renderedNotifications = ""
    showToast("Quick message deleted")
    render()
    return
  }
  if (target.dataset.moveQuickMessage) {
    const index = Number(target.dataset.quickMessageIndex)
    const next = target.dataset.moveQuickMessage === "up" ? index - 1 : index + 1
    if (index >= 0 && next >= 0 && next < state.quickMessages.length) {
      const previous = state.quickMessages
      const reordered = [...previous]
      const [item] = reordered.splice(index, 1)
      reordered.splice(next, 0, item)
      state.quickMessages = reordered
      if (!persistQuickMessages()) {
        state.quickMessages = previous
        showToast("Quick messages could not be reordered.")
        return
      }
      if (state.quickMessageEditor?.index === index) state.quickMessageEditor.index = next
      else if (state.quickMessageEditor?.index === next) state.quickMessageEditor.index = index
      state.renderedQuickMessages = ""
      state.renderedNotifications = ""
      render()
      requestAnimationFrame(() => app.querySelector(`[data-move-quick-message="${target.dataset.moveQuickMessage}"][data-quick-message-index="${next}"]`)?.focus())
    }
    return
  }
  if (target.hasAttribute("data-open-sessions")) {
    setSessionsOpen(true)
    requestAnimationFrame(() => app.querySelector(".sessions-header [data-close-sessions]")?.focus())
    return
  }
  if (target.hasAttribute("data-close-sessions")) {
    setSessionsOpen(false)
    return
  }
  if (target.hasAttribute("data-new-session")) {
    openNewSession(target.dataset.instanceId)
    return
  }
  if (target.hasAttribute("data-directory")) {
    target.form.elements.directory.value = target.dataset.directory
    target.form.querySelector('[role="alert"]').textContent = ""
    return
  }
  if (target.dataset.switchSession) {
    await switchSession(target.dataset.switchSession)
    return
  }
  if (target.hasAttribute("data-open-changes")) {
    setChangesOpen(true)
    requestAnimationFrame(() => app.querySelector(".changes-header [data-close-changes]")?.focus())
    return
  }
  if (target.hasAttribute("data-close-changes")) {
    setChangesOpen(false)
    return
  }
  if (target.hasAttribute("data-stop")) {
    const session = sessionFor(state.routeInstanceId, state.routeSessionId)
    setStopConfirmation({
      instanceId: state.routeInstanceId,
      sessionId: state.routeSessionId,
      retrying: session?.status?.type === "retry",
    })
    return
  }
  if (target.hasAttribute("data-cycle-agent")) {
    const key = conversationKey()
    const agents = state.agentSessionId === key ? state.agents : []
    const selected = state.selectedAgents.get(key)
    const currentIndex = agents.findIndex((agent) => agent.name === selected)
    const next = agents.length ? agents[(currentIndex + 1) % agents.length] : null
    if (next) switchAgent(next.name)
    restoreComposerFocus()
    return
  }
  if (target.hasAttribute("data-toggle-attention")) {
    state.attentionCollapsed = !state.attentionCollapsed
    updateAttention()
    return
  }

  const option = target.closest("[data-answer-option]")
  if (option) {
    const card = option.closest("[data-question-id]")
    const group = option.closest("[data-field-key]")
    const key = card.dataset.questionKey
    const fieldKey = group.dataset.fieldKey
    const answers = state.questionAnswers.get(key)
    const selected = answers[fieldKey] || []
    const label = option.dataset.answerOption
    if (option.dataset.multiple === "true") {
      answers[fieldKey] = selected.includes(label) ? selected.filter((x) => x !== label) : [...selected, label]
    } else {
      answers[fieldKey] = group.dataset.fieldType === "boolean" ? label === "true" : label
    }
    persistDrafts()
    state.renderedAttention = ""
    render()
    return
  }

  if (target.hasAttribute("data-submit-question")) {
    const card = target.closest("[data-question-id]")
    const rid = card.dataset.questionId
    const key = card.dataset.questionKey
    try {
      const answer = selectedAnswersFromCard(card)
      await api(`/api/instances/${encodeURIComponent(state.routeInstanceId)}/questions/${encodeURIComponent(rid)}/reply`, { method: "POST", body: JSON.stringify({ answer }) })
      state.questionAnswers.delete(key)
      persistDrafts()
      showToast("Answer sent")
    } catch (error) { showToast(error.message) }
    return
  }

  if (target.hasAttribute("data-reject-question")) {
    const card = target.closest("[data-question-id]")
    const rid = card.dataset.questionId
    try {
      await api(`/api/instances/${encodeURIComponent(state.routeInstanceId)}/questions/${encodeURIComponent(rid)}/reject`, { method: "POST" })
      state.questionAnswers.delete(card.dataset.questionKey)
      persistDrafts()
      showToast("Question rejected")
    } catch (error) { showToast(error.message) }
    return
  }

  if (target.dataset.permissionResponse) {
    const permission = pendingPermission(state.routeInstanceId, state.routeSessionId)
    if (!permission) return
    const permissionSessionId = requestSessionId(permission)
    if (!permissionSessionId) return showToast("Permission session not found")
    try {
      await api(`/api/instances/${encodeURIComponent(state.routeInstanceId)}/permissions/${encodeURIComponent(permissionSessionId)}/${encodeURIComponent(permissionId(permission))}/reply`, {
        method: "POST",
        body: JSON.stringify({ response: target.dataset.permissionResponse }),
      })
      showToast(target.dataset.permissionResponse === "reject" ? "Rejected" : "Approved")
    } catch (error) { showToast(error.message) }
  }
})

app.addEventListener("submit", async (event) => {
  if (event.target.matches("[data-archive-form]")) {
    event.preventDefault()
    await archiveSession(event.target)
    return
  }
  if (event.target.matches("[data-create-form]")) {
    event.preventDefault()
    await createAndOpenSession(event.target)
    return
  }
  if (event.target.matches("[data-rename-form]")) {
    event.preventDefault()
    const dialog = event.target.closest("dialog")
    const id = dialog.dataset.instanceId
    dialog.close()
    saveServerPreference(id, { name: event.target.elements.serverName.value.trim() })
    render()
    app.querySelector(`[data-rename-server="${CSS.escape(id)}"]`)?.focus({ preventScroll: true })
    return
  }
  const quickMessageSettings = event.target.closest("[data-quick-message-settings]")
  if (quickMessageSettings) {
    event.preventDefault()
    saveQuickMessageSettings()
    return
  }
  const form = event.target.closest("[data-composer]")
  if (!form) return
  event.preventDefault()
  if (state.loadingMessages) return showToast("Wait for the conversation to load.")
  stopDictation(true)
  const textarea = form.elements.message
  const text = textarea.value.trim()
  const sid = state.routeSessionId
  const iid = state.routeInstanceId
  const key = conversationKey(iid, sid)
  if ((state.loadingAttachments.get(key) || 0) > 0) return showToast("Wait for images to finish loading")
  if (state.quickMessageSending === key) return
  if (state.sendingMessages.has(key)) return
  const attachments = [...(state.messageAttachments.get(key) || [])]
  if (!text && attachments.length === 0) {
    setQuickMessagesOpen(true)
    requestAnimationFrame(() => app.querySelector("[data-send-quick-message]:not(:disabled), [data-open-quick-message-settings], [data-close-quick-messages]:not(.quick-message-backdrop)")?.focus())
    return
  }
  const agent = state.selectedAgents.get(key) || ""
  const model = currentModel()
  if (!model?.providerID || !model?.modelID) return showToast("Select a model before sending.")
  if (attachments.length > 0 && !supportsImages(catalogModel(model))) return showToast("This model does not support image attachments.")
  state.sendingMessages.add(key)
  updateAttachmentView()
  try {
    const images = attachments.map(({ mime, filename, url }) => ({ mime, filename, url }))
    await api(sessionApiPath(iid, sid, "messages"), { method: "POST", body: JSON.stringify({ text, agent, images, model }) })
    state.messageDrafts.delete(key)
    const sentIds = new Set(attachments.map((attachment) => attachment.id))
    const remaining = (state.messageAttachments.get(key) || []).filter((attachment) => !sentIds.has(attachment.id))
    if (remaining.length) state.messageAttachments.set(key, remaining)
    else state.messageAttachments.delete(key)
    persistDrafts()
    textarea.value = ""
    resizeComposerTextarea(textarea)
    if (routeMatches(iid, sid)) updateAttachmentView()
  } catch (error) {
    showToast(error.message)
  } finally {
    state.sendingMessages.delete(key)
    if (routeMatches(iid, sid)) updateAttachmentView()
  }
})

window.addEventListener("hashchange", () => {
  stopDictation(true)
  setStopConfirmation(null)
  document.body.classList.remove("changes-open", "sessions-open", "agent-drawer-open", "model-open", "quick-messages-open")
  state.modelPickerOpen = false
  state.quickMessagesOpen = false
  cancelJumpToLatest()
  cancelAnimationFrame(latestScrollFrame)
  latestScrollFrame = 0
  lastScrollY = 0
  const wasConversation = Boolean(state.routeSessionId)
  const route = routeFromHash()
  state.routeInstanceId = route.instanceId
  state.routeSessionId = route.sessionId
  const follow = savedFollow(route)
  if (state.follow?.terminalId !== follow?.terminalId || state.follow?.instanceId !== follow?.instanceId
    || state.pendingTuiSelection?.sessionId !== route.sessionId) {
    followTerminal(route.instanceId, follow?.terminalId)
  }
  state.directFollowInstanceId = ""
  state.messages = []
  state.agents = []
  state.agentSessionId = ""
  state.models = []
  state.modelSessionId = ""
  state.changes = []
  state.changesSessionId = ""
  state.changesOpen = false
  state.sessionsOpen = false
  state.conversationActionsOpen = false
  if (state.agentDrawerOpen) resetSessionBrowser()
  state.agentDrawerOpen = false
  state.diffs.clear()
  state.diffErrors.clear()
  state.loadingDiffs.clear()
  watchedConversation = null
  syncConversation()
  render()
  if (wasConversation && !state.routeSessionId) requestAnimationFrame(() => window.scrollTo(0, 0))
  if (state.routeSessionId) acknowledgeVisibleCompletion()
})

let stateRecoveryTimer = 0
let stateRecoveryInFlight = false

function cancelStateRecovery() {
  clearTimeout(stateRecoveryTimer)
  stateRecoveryTimer = 0
}

function scheduleStateRecovery() {
  // Give EventSource one retry before downloading the same state over HTTP.
  // Further errors must not postpone the fallback indefinitely.
  if (stateRecoveryTimer || stateRecoveryInFlight) return
  stateRecoveryTimer = setTimeout(async () => {
    stateRecoveryTimer = 0
    if (document.visibilityState !== "visible") return
    stateRecoveryInFlight = true
    try {
      await loadState()
    } finally {
      stateRecoveryInFlight = false
    }
  }, 4000)
}

window.addEventListener("scroll", () => {
  // Images can grow between scrollTo and its scroll event. A larger gap
  // alone doesn't mean the reader scrolled up.
  const movedUp = window.scrollY < lastScrollY
  lastScrollY = window.scrollY
  if (!state.routeSessionId) return
  const nearBottom = isNearBottom()
  if (state.scrollToLatestTimer) {
    if (movedUp || nearBottom) cancelJumpToLatest()
    else scheduleJumpToLatestFinish()
  }
  state.followMessages = nearBottom || (state.followMessages && !movedUp)
  updateScrollToLatestButton()
}, { passive: true })

window.visualViewport?.addEventListener("resize", revealComposerAfterViewportResize)
window.addEventListener("resize", revealComposerAfterViewportResize)

let devServerId = ""
const eventStream = createEventStream(() => new EventSource("/api/events?incremental=1"), {
  open: cancelStateRecovery,
  error: scheduleStateRecovery,
  "dev-server": (event) => {
    const nextId = JSON.parse(event.data).id
    if (devServerId && devServerId !== nextId) return location.reload()
    devServerId = nextId
  },
  "dev-reload": () => location.reload(),
  state: receiveState,
  "state-patch": receiveState,
  messages: receiveMessages,
  "message-patch": receiveMessages,
  "message-error": receiveMessages,
  "changes-invalidated": receiveMessages,
  "agent-event": (message) => {
    const event = JSON.parse(message.data)
    if ((event.type === "question.replied" || event.type === "question.rejected") && event.requestId) {
      state.questionAnswers.delete(scopedKey(event.instanceId, event.requestId))
      persistDrafts()
    }
    const switchedAgent = event.type === "session.next.agent.switched" ? event.data?.agent : event.message?.info?.agent
    if (event.instanceId && event.sessionId && switchedAgent) {
      state.selectedAgents.set(conversationKey(event.instanceId, event.sessionId), switchedAgent)
      if (routeMatches(event.instanceId, event.sessionId)) render()
    }
    if (event.type === "session.completed") acknowledgeVisibleCompletion(event.instanceId, event.sessionId, event.completedAt)
    if (event.type === "message.part" && event.part?.type === "patch" && routeMatches(event.instanceId, event.sessionId)) scheduleChangesRefresh()
  },
})

function receiveState(event) {
  snapshotRequests.cancel()
  const snapshot = JSON.parse(event.data)
  if (event.type === "state") {
    resetConversationRequests()
    streamId = snapshot.streamId
    watchedConversation = ""
  }
  applySnapshot(snapshot, event.type === "state-patch")
}

function suspendEventStream() {
  clearInterval(dictationSupportTimer)
  if (!speechDictation?.recognition?.stopping) stopDictation(true)
  eventStream.disconnect()
  streamId = ""
  watchedConversation = ""
  cancelStateRecovery()
  snapshotRequests.cancel()
  resetConversationRequests()
}

function resumeEventStream() {
  if (document.visibilityState !== "visible" || !eventStream.connect()) return
  if (!speechRecognitionConstructor() && canRecordAudio()) {
    checkDictationSupport()
    dictationSupportTimer = setInterval(checkDictationSupport, 15_000)
  }
  scheduleStateRecovery()
  acknowledgeVisibleCompletion()
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") resumeEventStream()
  else suspendEventStream()
})
window.addEventListener("pagehide", suspendEventStream)
window.addEventListener("pageshow", resumeEventStream)

// Keep the sidebar's search and scroll position when the conversation changes.
app.innerHTML = `${renderAgentDrawer()}<div data-view></div>`
const view = app.querySelector("[data-view]")
desktop.addEventListener("change", syncSidebarLayout)
syncSidebarLayout()
resumeEventStream()

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {})
render()
if (!desktop.matches && !initialRoute.sessionId) setAgentDrawerOpen(true)
