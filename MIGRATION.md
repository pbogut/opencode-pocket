# OpenCode 2.0 migration checkpoint

Target: OpenCode 2.0.29, with both the default shared daemon and `opencode --standalone`. OpenCode 1.x support has been removed from the bridge. This migration is in progress.

## Implemented

- The bridge uses the 2.0 HTTP endpoints, wrapped collections, pagination, execution events, and transcript format.
- Prompts use the new text and file payloads. Agent and model changes use their session endpoints. Stopping uses `interrupt?resume=false`.
- Forms support typed replies, option values, defaults, conditional fields, custom choices, and cancellation. Permission replies use the request ID in `event.data.id`, not the event's own ID.
- The CLI plugin uses `setup`, the 2.0 router, and memory storage for terminal identity across reloads.
- Each plugin runs an authenticated loopback relay through its connected SDK client. Standalone passwords stay inside OpenCode's client. The relay exposes only the operations Pocket uses.
- Pocket shares one bridge and event stream per server while tracking terminals separately. Each terminal has its own route and selection endpoint. Closing one terminal can switch the bridge to another relay, or back to the registered daemon.
- The drawer shows terminal cards. Conversation state and notification identities remain server/session-scoped.
- Discovery reads and validates OpenCode's private service registration instead of using mDNS. `OPENCODE_SERVICE_FILE` overrides the default XDG path.
- New browser modules are embedded in the executable and included in the PWA cache.
- The Arch package installs the relay beside the CLI plugin.

## Verified so far

`make verify` passes with Bun 1.4.3: 86 tests, both syntax checks, the executable build, and the smoke test without Bun or Node on PATH.

Tests against the released 2.0.29 binary covered:

- Session creation, reads, and deletion; form replies with typed values.
- Two real TUIs sharing the default daemon alongside a standalone TUI.
- Targeted session selection and relay failover after closing one shared-server terminal.
- Permission replies that actually remove the request from the server's pending list. A live test caught the event-ID/request-ID distinction, and regression tests now cover it.

Browser checks with Chromium at a mobile viewport covered transcript text, reasoning, tool details, conditional forms, model catalog loading, terminal cards, session creation and following, and offline PWA reloads with the new modules cached. The initial browser permission check only observed local dismissal; the subsequent server-side check found and verified the request-ID fix.

Temporary test tools live under `/tmp/pbogut/opencode/pocket-v2/`. They use isolated XDG directories. They are not repository dependencies or permanent tests.

## Remaining work

1. Update `README.md`, environment examples, and `AGENTS.md`. They still describe the old 1.x setup, mDNS, and `tui.json`. The new CLI loader ignores direct file entries: configure the plugin package directory in `cli.json`, using `plugins` and the object form with `package` and `options`. The Arch installation should use the installed plugin directory as well.
2. Check model and agent synchronization against real 2.0 transcripts. User messages no longer carry those selections directly; switches and assistant messages supply them. Review pagination boundaries, unsent browser selections, and TUI-originated changes before considering this complete.
3. Exercise real prompt submission, images, interruption, usage/cost, and file diffs end to end. Current coverage for several of these is the HTTP integration fixture rather than a live model run.
4. Exercise multiple standalone TUIs together, daemon restart, plugin reload, missing-token recovery, and closing the last shared terminal. The latter has a unit test for direct-daemon fallback. Inspect the plugin's discovery timer lifecycle when testing recovery.
5. Review reconnect/state-refresh ordering so slow refreshes cannot overwrite newer live events. Check retry-to-running transitions and session metadata updates at execution completion.
6. Verify notification delivery and clearing with the new execution events. Unit tests cover completion suppression and existing notification behavior; real Web Push/ntfy delivery has not been exercised during this migration.
7. Repeat `make verify` after further changes and keep committing verified increments.

The user's installed OpenCode remains 1.19.0. Testing used a downloaded 2.0.29 binary under the temporary directory; no global OpenCode configuration was changed.
