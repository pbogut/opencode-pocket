# OpenCode 2.0 migration

Pocket now targets OpenCode 2.x, tested against the released 2.0.29 binary. Both the default shared daemon and `opencode --standalone` work, including mixed running terminals. OpenCode 1.x support has been removed from the bridge.

## Implemented

- The bridge uses the 2.0 HTTP endpoints, wrapped collections, pagination, execution events, and transcript format.
- Prompts use text and file URIs; stored transcript attachments use resolved base64 data. Agent and model changes use their session endpoints. Stopping uses `interrupt?resume=false`.
- Forms support typed replies, option values, defaults, conditional fields, custom choices, and cancellation. Permission replies use the request ID in `event.data.id`, not the event's own ID.
- The CLI plugin uses `setup`, the 2.0 router, and memory storage for terminal identity across reloads.
- Each plugin runs an authenticated loopback relay through its connected SDK client. Standalone passwords stay inside OpenCode's client. The relay exposes only the operations Pocket uses.
- Pocket shares one bridge and event stream per server while tracking terminals separately. Each terminal has its own route and selection endpoint. Closing one terminal can switch the bridge to another relay, or back to the registered daemon.
- The drawer shows terminal cards. Conversation state and notification identities remain server/session-scoped.
- Prompt selections are recovered from provider steps even when pagination omits earlier switch records. The composer follows server-side selections while preserving unsent local model choices.
- Refreshes preserve newer live events, including deletion and answered-request markers. Session metadata refreshes at execution completion, and new provider steps clear retry status.
- Discovery reads and validates OpenCode's private service registration instead of using mDNS. `OPENCODE_SERVICE_FILE` overrides the default XDG path.
- New browser modules are embedded in the executable and included in the PWA cache.
- The Arch package installs the relay beside the CLI plugin.

## Verification

`make verify` passes with Bun 1.4.3: 94 tests, both syntax checks, the executable build, and the smoke test without Bun or Node on PATH.

Tests against the released 2.0.29 binary covered:

- Session creation, reads, and deletion; form replies with typed values.
- Two real TUIs sharing the default daemon alongside two standalone TUIs.
- Targeted session selection and relay failover after closing one shared-server terminal.
- Local plugin reload preserving terminal identities, shared-daemon restart and reconnect, and direct-daemon fallback after closing the last shared terminal.
- Permission replies that actually remove the request from the server's pending list. A live test caught the event-ID/request-ID distinction, and regression tests now cover it.
- Prompt execution against a deterministic localhost OpenAI-compatible provider: a real OpenCode write tool call, snapshot diffs, image decoding and provider submission, transcript selection metadata, usage/cost, interruption, and failure outcomes. Interrupted and failed executions did not emit completion notifications.
- ntfy HTTP delivery and sequence clearing against a local receiver, driven by the real OpenCode execution and form events.

Browser checks with Chromium at a mobile viewport covered transcript text, reasoning, tool details, live diffs and images, conditional forms, model catalog loading, terminal cards, session creation and following, and offline PWA reloads with the new modules cached. Additional checks confirmed that unsent model selections survive refresh and apply to subsequent prompts, and server-side mode changes update the composer. Form values and permission resolution were checked on the server after browser submission.

Temporary test tools live under `/tmp/pbogut/opencode/pocket-v2/`. They use isolated XDG directories. They are not repository dependencies or permanent tests.

Web Push vendor delivery and microphone speech input still need device-specific testing. Existing notification and dictation behavior was retained; the migration's notification checks used local HTTP ntfy delivery and the test suite.

## Setup change

Configure the plugin package directory in `cli.json`, using `plugins` and the object form with `package` and `options`. The CLI loader ignores direct `tui.js` file entries. The Arch installation likewise uses `/usr/lib/opencode-pocket/plugin` as its plugin directory. See `README.md` for complete setup examples.

Testing used isolated XDG directories and a downloaded 2.0.29 binary. No global OpenCode configuration or installation was changed.
