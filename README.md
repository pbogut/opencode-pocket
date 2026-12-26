# OpenCode Pocket

A mobile-first web control surface for OpenCode. It talks to OpenCode's HTTP API and event stream instead of emulating a terminal.

Current features:

- discovers OpenCode's local shared server and private standalone servers reported by the CLI plugin
- keeps sessions and requests isolated by OpenCode server
- shows working, retry, idle, blocked, and offline states in the toolbar summary and sidebar
- receives live conversation updates and shows history, reasoning, tool details, and diffs
- renders Markdown in streaming assistant replies, with horizontal scrolling for wide tables and code blocks
- draws fenced `mermaid` diagrams in assistant replies once the closing fence arrives. Rendering runs locally and follows your device's color preference. Invalid or oversized diagrams stay visible as code.
- answers typed forms and permission requests
- sends follow-up prompts and aborts running sessions
- creates and switches sessions, with optional OpenCode TUI synchronization
- cycles directly through active sessions blocked on questions or permissions
- selects OpenCode modes and models, including image-capability checks
- shows current context usage and cumulative session cost in the conversation actions menu
- transcribes speech with local Hex or the browser's Web Speech API
- preserves drafts per server and session
- installs as a PWA and delivers background Web Push or ntfy blocker and completion notifications
- supports keeping OpenCode on localhost so only Pocket needs to be exposed to your phone

## Requirements

- OpenCode 2.0.29 or newer in the 2.x series; OpenCode 1.x is no longer supported
- a modern browser with EventSource support; service workers are needed for PWA shell caching
- HTTPS or another secure context for phone-side PWA installation, notifications, and microphone access
- Bun 1.3 or newer only when running from a source checkout or building a package

The installed Arch package contains a standalone executable and does not require Bun or Node.js at runtime.

For local dictation, run [Hex](https://github.com/anomalyco/hex) with a speech model loaded under the same user as Pocket. Pocket discovers its [streaming API](https://github.com/anomalyco/hex/blob/dev/docs/streams.md) automatically. The browser needs microphone access and Web Audio worklets. Browsers with the Web Speech API can also dictate without Hex.

Install Pocket's dependencies:

```bash
bun install --frozen-lockfile
```

## 1. Start OpenCode

Start OpenCode normally:

```bash
opencode
```

OpenCode 2.0 starts or connects to a shared background server. Pocket discovers that server through `~/.local/state/opencode/service.json`, including its generated authentication credentials. With `XDG_STATE_HOME` set, it reads `$XDG_STATE_HOME/opencode/service.json`. Set `OPENCODE_SERVICE_FILE` for a different registration path.

Private servers are supported too:

```bash
opencode --standalone
```

Install the CLI plugin from step 3 to discover standalone terminals and synchronize session selection. Shared-server and standalone terminals can run together. Each terminal gets its own card, while terminals on the same server share one Pocket connection and event stream. Session and request IDs remain namespaced by server.

No port flags or shell wrapper are required. Without the plugin, Pocket can control the shared server's sessions independently of terminal navigation.

### Static server fallback

Discovery is optional. Pocket can also connect to a fixed server:

```bash
# Terminal 1
OPENCODE_PASSWORD='strong-password' opencode serve --hostname 127.0.0.1 --port 4096

# Terminal 2
OPENCODE_URL=http://127.0.0.1:4096 OPENCODE_PASSWORD='strong-password' bun run start
```

Set `OPENCODE_DISCOVERY=false` to disable service-file discovery. Authenticated reports from the CLI plugin are independent of this setting; omit the plugin as well if Pocket should use only `OPENCODE_URL`. A server started with `opencode serve` has no interactive TUI, so session selection remains independent.

Use the same password in both processes. If you omit it from `serve`, OpenCode generates a password and prints it at startup; configure that value in Pocket.

## 2. Configure Pocket

Create dedicated production and development profiles without overwriting existing files:

```bash
make config
$EDITOR ~/.config/opencode-pocket/env
$EDITOR ~/.config/opencode-pocket/env.dev
```

`bun run start` and the installed `opencode-pocket` command load `env`. `bun run dev` and `make dev` load `env.dev` and enable watch/live-reload mode. Existing process environment variables take precedence over values from the profile.

Set `OPENCODE_POCKET_PROFILE=test` or pass `--profile test` to load `env.test`. Set `OPENCODE_POCKET_CONFIG=/path/to/file` or pass `--config /path/to/file` to use an explicit file; an explicit file must exist. Missing default or named profile files are allowed and leave the built-in defaults in effect.

Open <http://127.0.0.1:8787>. Pocket listens only on loopback by default.

## 3. Enable TUI synchronization

This step enables terminal following and standalone discovery. Without the plugin, Pocket can use the local service registration or `OPENCODE_URL` to control sessions, but Pocket and each TUI choose sessions independently.

Unless `OPENCODE_POCKET_TOKEN` is set, Pocket creates a private shared token on startup at:

```text
~/.local/state/opencode-pocket/plugin-token
```

When `XDG_STATE_HOME` is set, Pocket uses `$XDG_STATE_HOME/opencode-pocket/plugin-token` instead.

Add the CLI plugin to `~/.config/opencode/cli.json`. Use the package directory, not the `tui.js` file. While working from this checkout:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": [
    {
      "package": "file:///absolute/path/to/opencode-pocket/packages/opencode-pocket-plugin",
      "options": {
        "pocketUrl": "http://127.0.0.1:8787"
      }
    }
  ]
}
```

To report the same TUI to production and development Pocket processes, use `pocketUrls` instead:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": [
    {
      "package": "file:///absolute/path/to/opencode-pocket/packages/opencode-pocket-plugin",
      "options": {
        "pocketUrls": [
          "http://127.0.0.1:8787",
          "http://127.0.0.1:8788"
        ]
      }
    }
  ]
}
```

Each target has an independent queue, timeout, and retry schedule, so an unavailable development server does not interrupt production reports. The existing singular `pocketUrl` and `url` options remain supported.

For a published 2.0-compatible plugin package, use its package name as `package`; OpenCode resolves its `./tui` export automatically.

The plugin and Pocket use the same default token path. To override it, set `OPENCODE_POCKET_TOKEN_FILE` for both processes or add `"tokenFile"` to the plugin options. You may instead provide the token directly through `OPENCODE_POCKET_TOKEN` to both processes.

Quit and restart OpenCode after installing the plugin. OpenCode 2.0 can hot-reload local plugin changes, and the plugin preserves terminal identity across reloads. It retries when Pocket or its token file is initially unavailable.

The plugin starts a token-authenticated loopback relay through its connected OpenCode client. This lets Pocket use a standalone server without copying its generated password. Only local HTTP OpenCode servers are registered. Browser snapshots never contain relay addresses or credentials.

In Herdr, the plugin matches `HC_TERMINAL_ID` against `herdr-app ls` once a minute. It reports the matching space ID, space and tab names, and their positions. If the window is closed, the plugin uses the terminal's `hc get` labels and Pocket keeps the last known order. Ambiguous labels stay on individual cards. Without a label, the card shows a terminal number.

If you use the `pbogut-spaces` mod, the plugin also reads its rows and project links from `shared.json` in Herdr's config directory. It uses `git rev-parse --git-common-dir` to identify worktrees of the same repository. The report includes the matching display fields, a repository ID derived from that path, and the parent space ID for linked children. The shared file, Git path and unrelated terminal records stay local. Without the mod, Pocket uses the ordinary Herdr space names.

When synchronization is active:

- the conversation header shows a terminal icon and the terminal name
- opening a terminal card follows its current root session without changing the terminal
- a terminal on its home screen shows a disabled `Home` card
- `Recent sessions` in the conversation menu lists the 10 newest root sessions in the terminal's directory. Selecting or creating a session there switches that terminal
- TUI navigation updates Pocket only while Pocket is following that terminal
- returning a followed TUI to its home screen returns Pocket to the empty conversation landing
- other terminals update their markers without taking over Pocket navigation
- closing one terminal leaves other terminals connected; when possible, Pocket switches to another relay or back to the shared daemon's direct connection

## Using Pocket

On screens at least 960 pixels wide, the sidebar stays beside the conversation. Click `‹` to collapse it and `☰` to bring it back. Pocket remembers this choice in your browser. On narrower screens, tap `☰` or swipe from the left edge of a conversation to open the drawer. It opens automatically on startup when no conversation is selected.

Tap a tab or swipe across the tab strip. Pocket remembers your choice in this browser. The default is **Terminals** when a terminal is connected, otherwise **Sessions**.

- **Terminals** shows one card per connected OpenCode terminal. Choose the terminal you want Pocket to follow, even if several show the same conversation. With Herdr, the default is **Sort by → Herdr**. Each space lists its tabs in window order, with unmatched terminals under **Other terminals**. Tap a heading to collapse or expand it. Choose **Path**, **Recency**, or **Status** for a flat list. Pocket remembers your sort and collapsed groups in this browser.
- **Sessions** opens conversations independently of terminal navigation. Tap a server heading to expand or collapse its list. A single server starts expanded. With multiple servers, all start collapsed. Pocket remembers your choices in this browser.

With `pbogut-spaces`, the Terminals tab shows a single branch beside the project name and groups multiple branches under a project heading. Registered child worktrees nest under their parent when both have connected terminals. Pocket drops leading dates like `2026-10-15-` from branch labels. Hover over the heading to see the full branch name.

If Herdr hasn't saved a child space's link yet, Pocket checks the registered worktree folder, Git repository and branch before nesting it. If only `oc-integrate` remains in a former child space, Pocket shows it alongside the terminals for its current checkout. This requires a single matching space with the same Git repository and OpenCode directory. Saved project names must also agree.

In the Sessions tab, each heading shows the number of root sessions on that server. Expand it to see the 10 most recent, then use `Show more` for older sessions. Searching by title or directory reveals matches across all servers, including collapsed ones. Clear the search to restore your layout.

Tap the archive icon beside a session or choose **⋮ → Archive session** in a conversation. Check the title and server, then confirm. OpenCode keeps the messages. An open conversation stays open, including when you follow a terminal.

To find an archived conversation, tap the archive icon beside **Search sessions**. The icon lights up and each server lists its most recently archived sessions first. You can search by title or directory and open a conversation without restoring it. Tap the icon again to return to the regular list. Archived sessions stay out of the **Sessions** tab count and **Recent sessions**.

The heading for each server shows its address and stays visible as you scroll. Tap the pencil to give a server a name such as `Coding` or `Chat`. Clear the name and save to return to the address. When several servers are connected, each terminal card also shows its server.

Tap `+` beside a server to open **New session**. Check the server and working directory, then tap **Create session**. You can switch servers, pick a recent directory or enter an absolute path on that server. This leaves terminal navigation alone. To open the new session in a specific terminal, select the terminal and use **Recent sessions → New session**. That opens the same sheet with the server and directory fixed to that terminal.

Pocket saves server names and the last directory used to create a session outside a terminal in this browser, keyed by server identity. A server that changes ports gets a new identity. When you're following a terminal, `+` on its server suggests that terminal's directory first.

For example, open a coding terminal under **Terminals** to follow it from your phone. Then open a chat under **Sessions**. The header now shows a chat icon and the server name. Changing sessions on the PC leaves the chat open on your phone. Anyone viewing the same conversation still sees its messages.

Reloading the page preserves your selection. Opening a conversation link in a fresh tab follows a terminal if exactly one matches. Notification links open independently.

From a conversation:

- open the sidebar with the menu button or a swipe from the left edge
- use the refresh button to refresh sessions, statuses, questions, and permissions for known servers
- read green `idle`, yellow `working` or `retry`, red `blocked`, and gray `offline` status indicators
- tap `N blocked` to cycle through conversations that need an answer. Each opens independently, and the toolbar counts a session once even if two terminals show it
- use `Recent sessions` to switch or create a session. When browsing through **Sessions**, this lists the server's 10 newest root sessions
- select an OpenCode mode in the composer; the selection is used for subsequent prompts
- open the model picker to search connected providers and select a model for the current session and mode
- choose thinking effort next to the model name when the model offers variants. Select `default` to clear the override. Each assistant reply shows the variant used for that reply
- open conversation actions to see the latest completed response's context usage and the session's cumulative cost
- attach images from the picker or paste screenshots into the composer; remove unwanted previews before sending
- tap an image in a Markdown reply to open it at full size
- tap a Mermaid diagram to expand it. Pinch or use `+` and `−` to zoom, drag to pan, and tap `Fit` to see the whole diagram. Tap `Source` to read the code and `Diagram` to return to the same view
- assistant activity starts collapsed. The summary counts actions and distinct files changed. A spinner marks the current tool or `Thinking`. Tap the summary to see each action, then tap `Changes` for file diffs or a command for its options and output. Commands you type with `!` and errors stay visible
- open the changes view to inspect changed turns and load file diffs on demand
- tap the microphone to dictate and tap again to finish
- press Send with an empty composer to choose a quick message, or hold Send to replace the current draft; choosing one switches to its configured mode and sends it

Pocket records on the device where you tap the microphone. It streams audio to the Pocket server for transcription with Hex's current model and language. This leaves the desktop microphone, recording overlay and clipboard alone. Models that support live previews show words as you speak.

If Hex is unavailable or busy when you start, Pocket uses the browser's speech recognition where supported. The browser may send audio to a remote service. Android uses non-continuous recognition in this mode. If Hex disconnects during dictation, Pocket keeps the draft and shows an error. It never switches engines mid-recording.

Dictation appends text to the draft and never sends automatically. Editing the draft, sending or switching sessions cancels dictation. Switching apps stops active recording. If you already tapped Stop, Pocket lets Hex finish the transcript for the original draft.

The sidebar's Settings button opens notification controls and the quick message editor. Each quick message has a name, prompt, and OpenCode mode. Quick messages are stored in `localStorage`, so they persist across browser restarts but remain local to that browser and Pocket origin. A quick message whose mode is unavailable in the current session remains visible but cannot be sent.

Model selections are tracked independently for each server, session, and mode. An unsent browser selection remains local to that browser. Pocket follows the current session's agent and model, and associates real user prompts with the provider step that received them. Synthetic continuation messages do not replace a browser selection.

Image prompts support JPEG, PNG, WebP, and GIF. A message can contain up to four images, with a 5 MiB limit per image and a 10 MiB combined limit. The browser also limits unsent image drafts across all sessions in the current tab to 10 MiB. Images remain attached while switching sessions in the current browser tab, but unlike text drafts they are not stored across reloads. Models explicitly marked as lacking image input are unavailable while images are attached and cannot receive image prompts.

For local OpenCode servers, Pocket previews Markdown images such as `![Screenshot](screenshots/result.png)` in assistant replies. Relative paths start in the session directory. Files must be inside that directory, `$TMPDIR/opencode` or `/tmp/<username>/opencode`, with no symlinks. Previews support JPEG, PNG, WebP and GIF up to 5 MiB each. Pocket shows the description if the file is missing and never fetches remote images.

## 4. Use Pocket on Android through Tailscale

The recommended deployment is:

```text
Android Chrome/PWA
       |
   Tailscale HTTPS
       |
OpenCode Pocket :8787
       |
 localhost only
       |
OpenCode servers
```

Keep Pocket and OpenCode bound to `127.0.0.1`, then expose Pocket with Tailscale Serve. This is the recommended architecture and avoids exposing OpenCode's powerful API directly to the LAN or internet. A manually configured `OPENCODE_URL` is not restricted to loopback, so secure any remote OpenCode server separately.

After opening the HTTPS Pocket URL, install the PWA, open the sidebar, and use its Settings button to open notification settings. Enable notifications for that device, then choose whether to receive blockers, completed tasks, or both. Blockers cover questions and permission requests. Completion notifications apply to successful root-session transitions from working or retrying to idle; child sessions and sessions ending in error do not produce them.

Pocket supports Web Push and ntfy as independent notification destinations. Each browser stores its own blocker and completion choices. Configuring an ntfy topic makes that destination available; enable it and choose its events in the notification panel. This lets a phone use ntfy while a laptop uses browser notifications. Pocket clears ntfy blocker notifications after the question or permission is resolved. Opening a completed session in a visible Pocket window clears its ntfy and Web Push completion notifications; a background window leaves them in place. Web Push blockers are suppressed while any Pocket window is visible. Notification text is generic on the lock screen; tapping it opens the affected session.

The service worker caches the application shell for reloads with a network-first strategy and handles push delivery. API responses are never cached, and Pocket does not provide offline OpenCode control or background synchronization.

## Arch Linux Package

The included `opencode-pocket-git` PKGBUILD installs Pocket as a per-user service with access to the local service registration and shared plugin token path. Build and install it with:

```bash
make arch-install
make config
systemctl --user enable --now opencode-pocket
```

`make arch-install` builds the package before installing it. To build without installing, use `make package`. Packages are written to `dist/arch/packages`. `make package` builds the current working tree through a temporary source archive and uses the active Bun from `PATH`, including a mise-managed installation. The resulting native package depends on `glibc`. The `-git` PKGBUILD declares Bun and Git as build dependencies when used directly or published to AUR, and defaults to the latest GitHub commit. `make arch-check` additionally validates the PKGBUILD and built package with `namcap`.

By default, packaging runs `make verify` and the PKGBUILD's `check()` step. For a quick update after testing locally, run `SKIP_TESTS=1 make arch-install` or `SKIP_TESTS=1 make package` to skip both steps, including syntax checks and the binary smoke test.

Inspect the service with:

```bash
systemctl --user status opencode-pocket
journalctl --user -u opencode-pocket -f
```

The package installs the CLI plugin and relay in `/usr/lib/opencode-pocket/plugin`. Use this directory in `cli.json`:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": [{ "package": "file:///usr/lib/opencode-pocket/plugin" }]
}
```

The service and direct launcher both load `~/.config/opencode-pocket/env`. The package only installs examples under `/usr/share/doc/opencode-pocket/`; it never writes into a user's home directory. `make config` creates user copies with mode `0600` and preserves any existing files.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENCODE_DISCOVERY` | `true` | Discover the local shared service; `0`, `false`, and `off` disable it |
| `OPENCODE_SERVICE_FILE` | `~/.local/state/opencode/service.json` | OpenCode service registration, relative to `XDG_STATE_HOME` by default |
| `OPENCODE_URL` | empty | Add a fixed OpenCode server alongside discovered instances |
| `OPENCODE_USERNAME` | `opencode` | Basic auth username for a configured fixed server |
| `OPENCODE_PASSWORD` | empty | Basic auth password for a configured fixed server |
| `OPENCODE_DIRECTORY` | empty | Optional session-list directory filter and directory fallback |
| `OPENCODE_POCKET_TOKEN` | empty | Explicit TUI plugin bearer token |
| `OPENCODE_POCKET_TOKEN_FILE` | XDG state path | Shared TUI plugin token file |
| `OPENCODE_POCKET_VAPID_SUBJECT` | `mailto:opencode-pocket@localhost` | Web Push VAPID contact subject |
| `OPENCODE_POCKET_VAPID_PUBLIC_KEY` | generated | Optional explicit VAPID public key; set both keys together |
| `OPENCODE_POCKET_VAPID_PRIVATE_KEY` | generated | Optional explicit VAPID private key; set both keys together |
| `OPENCODE_POCKET_VAPID_FILE` | XDG state path | Generated Web Push VAPID key file |
| `OPENCODE_POCKET_PUSH_SUBSCRIPTIONS_FILE` | XDG state path | Browser push subscriptions and preferences |
| `OPENCODE_POCKET_NTFY_TOPIC` | empty | Enable the ntfy destination with this topic |
| `OPENCODE_POCKET_NTFY_URL` | `https://ntfy.sh` | ntfy server URL |
| `OPENCODE_POCKET_NTFY_TOKEN` | empty | Optional ntfy bearer token |
| `OPENCODE_POCKET_PUBLIC_URL` | empty | External Pocket origin used for notification session links |
| `OPENCODE_POCKET_NOTIFICATION_SETTINGS_FILE` | XDG state path | Global notification destination preferences |
| `OPENCODE_POCKET_CONFIG` | empty | Explicit launcher environment file; otherwise use the selected XDG profile |
| `OPENCODE_POCKET_PROFILE` | empty | Load `env.NAME` instead of `env` |
| `XDG_STATE_HOME` | `~/.local/state` | Base directory for the default plugin token path |
| `XDG_CONFIG_HOME` | `~/.config` | Base directory for launcher environment profiles |
| `HOST` | `127.0.0.1` | Pocket listen address |
| `PORT` | `8787` | Pocket listen port |

The TUI plugin accepts `OPENCODE_POCKET_URL`, which defaults to `http://127.0.0.1:8787`, or a comma-separated `OPENCODE_POCKET_URLS` list. Plugin options override these with `pocketUrls`, singular `pocketUrl`, or the `url` alias. The `tokenFile` option overrides the shared token path.

Discovered shared servers use credentials from their private registration file. CLI relays use Pocket's shared plugin token. `OPENCODE_USERNAME` and `OPENCODE_PASSWORD` configure the fixed-server fallback. Session metadata takes precedence over `OPENCODE_DIRECTORY` for location-scoped catalogs and new sessions.

Herdr is optional. Pocket uses its space and tab information for display and the OpenCode plugin for terminal discovery and control.

## Pocket API

```text
GET  /api/health
GET  /api/state
GET  /api/events                                      SSE
GET  /api/events?incremental=1                        SSE
PUT  /api/events/:streamId/conversation
POST /api/refresh
GET  /api/notifications
PUT  /api/notifications/subscription
DELETE /api/notifications/subscription
PUT  /api/notifications/ntfy
PUT  /api/notifications/completed

POST /api/instances/:instance/sessions
GET  /api/instances/:instance/sessions/:session/messages
POST /api/instances/:instance/sessions/:session/messages
GET  /api/instances/:instance/sessions/:session/images/:part/:key
GET  /api/instances/:instance/sessions/:session/changes
GET  /api/instances/:instance/sessions/:session/diff?messageId=:message
GET  /api/instances/:instance/sessions/:session/agents
GET  /api/instances/:instance/sessions/:session/models
POST /api/instances/:instance/sessions/:session/agent
POST /api/instances/:instance/sessions/:session/abort
POST /api/instances/:instance/sessions/:session/select

POST /api/instances/:instance/questions/:request/reply
POST /api/instances/:instance/questions/:request/reject
POST /api/instances/:instance/permissions/:session/:request/reply

POST   /api/plugin/tui-state
DELETE /api/plugin/tui-state
```

Important request and response details:

- `POST /api/refresh` refreshes known servers; service discovery polls independently
- `POST .../sessions` accepts optional `{ "directory": "...", "terminalId": "..." }` and returns `201`. With a terminal ID, it creates and selects the session in that terminal's directory. Without a terminal ID, it leaves terminals alone
- `GET .../messages?limit=N` defaults to 100 messages and caps the limit at 300
- `GET .../images/:part/:key` returns a local image referenced in an assistant text part. Pocket looks up the image key in the parsed transcript and returns `404` if the image is unavailable.
- `POST .../messages` accepts optional text and images as `{ "text": "...", "agent": "optional-mode", "model": { "providerID": "openai", "modelID": "gpt-5.6-sol", "variant": "optional" }, "images": [{ "mime": "image/png", "filename": "screen.png", "url": "data:image/png;base64,..." }] }` and returns `202`; at least text or one image is required
- `GET .../models` returns sanitized metadata, including context limits, for connected, non-deprecated models; provider credentials, pricing, and model options are never exposed
- `GET .../diff` requires the `messageId` query parameter
- `POST .../agent` requires `{ "agent": "mode-name" }`
- `POST .../select` requires `{ "terminalId": "..." }` and returns `400` if omitted. Both switching and creating with a terminal ID return `409` if the terminal is disconnected, has no selected session, or the requested directory differs from the terminal's
- form replies use the question endpoint with `{ "answer": { "field-key": "value" } }`; values may be strings, numbers, booleans, or string arrays
- permission replies require `{ "response": "once" }`, `"always"`, or `"reject"`
- `/api/events` emits state snapshots and normalized OpenCode agent and TUI events over SSE
- Pocket uses `/api/events?incremental=1`. Each connection starts with `state`. Subsequent `state-patch` events contain changed sessions, removed `[instanceId, sessionId]` pairs and replacements for any changed metadata fields. Terminal updates arrive in `instances`.
- `PUT /api/events/:streamId/conversation` subscribes the same connection to one conversation. Use the `streamId` from the initial `state` and send `{ "generation": 1, "instanceId": "...", "sessionId": "..." }`. Increase `generation` on every switch. Send two empty IDs to unsubscribe. The server ignores older generations.
- A subscription starts with `messages` for the latest 120 transcript records. `message-patch` events carry changed message metadata, parts and text additions. An optional `order` lists the remaining message IDs in display order. The browser ignores events from previous subscription generations.

Pocket shares one transcript per watched server and session. Text and reasoning fragments come from OpenCode events. For tool results and other transcript changes, Pocket usually reads the last six records from OpenCode. It reads the full window again after a gap, a history rewrite or an upstream reconnect. A slow browser receives a patch against its own last update when its connection can accept data again.

The browser never receives the OpenCode password or plugin token. The plugin endpoint requires its bearer token, but the browser-facing UI and API have no authentication. Do not bind Pocket to an untrusted network; keep `HOST=127.0.0.1` and expose it through an authenticated private HTTPS layer such as Tailscale Serve.

## OpenCode compatibility notes

Pocket targets OpenCode 2.x and has been exercised against 2.0.29. Protocol handling lives in `src/opencode.mjs`; `src/opencode-message.mjs` translates the transcript into Pocket's presentation format. The browser uses Pocket's API, not OpenCode's API directly.

OpenCode 2.0 shares a database across its server processes, but active executions, forms, and permission requests belong to the process handling them. Pocket keeps server identity in every session/request key and sends replies through that server's connection. An event ID is distinct from the permission request ID carried in its data.

Catalog reads use the session's location. Session actions use session-scoped endpoints. Pocket reconciles missed events after reconnecting and preserves newer live changes when an earlier HTTP refresh finishes late.

## Deliberately not in v0.1

- authentication on Pocket's browser-facing UI
- terminal fallback
- todos
- non-image file uploads

## Development

```bash
make help
make config
make verify
make dev
```

The equivalent Bun commands are:

```bash
bun run test
bun run check
bun run build
bun run test:binary
bun run dev
```

`bun run test` runs the backend, discovery, instance lifecycle, token, launcher-profile, bridge, and TUI plugin tests. `bun run check` performs JavaScript syntax checks; it is not a linter or type checker. `bun run build` creates `dist/opencode-pocket`, and `bun run test:binary` verifies that it starts with neither Bun nor Node.js available on `PATH`, serves the embedded PWA, and shuts down cleanly. Browser interactions, dictation, notifications, and PWA behavior still require manual browser testing.

Plugin package checks:

```bash
bun run --cwd packages/opencode-pocket-plugin test
bun run --cwd packages/opencode-pocket-plugin check
```

`bun run dev` restarts the Bun server when backend modules change and reloads connected browsers when backend or `public/` files change.

Arch package helpers:

```bash
make package
make arch-install
make arch-check
make package-clean
```
