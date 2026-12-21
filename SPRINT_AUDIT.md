# Sprint implementation and deployment audit

Reviewed: 20 December 2026. Source revision: `3f0a23e5b5e0bc41fe10cc4fecd7f5713ff7967d`.

## Verdict

**The implementation does not yet achieve the sprint's end-to-end logic and is not ready for deployment.** `SPRINT_PLAN.md` contains 65 checkboxes: 61 checked and four unchecked. Several checked items have implementation defects, beyond the four acknowledged rollout tasks. F01–F09 were fixed locally after this audit; distributed and hard-crash acceptance still need live validation.

This audit now includes the F01–F09 fixes and their local verification. Sprint checkboxes were left unchanged. Dependencies declared by the repository were installed to run the tests; no dependencies were added to manifests. The pre-existing `.DS_Store` modification was left alone. No cloud data was migrated and no service was deployed.

Evidence labels below distinguish **reproduced** failures, **source-reviewed** defects, and **unverified** external gates. “Supported locally” means code and the relevant local tests support the stated implementation; it does not certify production operation. Every checkbox is mapped individually in the final section.

## Validation performed

| Check | Current result | Meaning and limits |
| --- | --- | --- |
| Initial `npm test` | 89 passed; seven failed test/test-file entries | Missing installed dependencies and sandbox loopback denial prevented a valid full run. |
| `npm ci --cache /tmp/quiplash-audit-npm-cache` | Passed after network escalation; 151 packages installed | Lockfile installation reported zero vulnerabilities. This is not a comprehensive security assessment. |
| `npm test` after install, with loopback access | 109 passed, one failed | `test/game-page.test.js` imports `app.js` without supplying required environment settings. Current workspace lacks `AZURE_COSMOS_DB_CONNECTION_STRING`. |
| Full Node suite with dummy fixture configuration | **110/110 passed** | Node v24.11.0; repository requests Node 26.x. No live database was used. |
| F01 reverification after fix, same fixture configuration with loopback access | **111/111 passed** | New create → room socket join → lobby case passed. No live database or browser was used. |
| F02 reverification with local `.env` and loopback access | **112/112 passed** | Served game/display scripts request WebSocket, and both Socket.IO namespaces accept a WebSocket handshake with the configured Origin. No live browser or deployed instance was used. |
| F03 reverification with local `.env` and loopback access | **113/113 passed** | A failed `503` room save leaves no stored answer; a same-key retry commits it. Other storage failure classes and multi-worker operation remain unverified. |
| F04 reverification with local `.env` and loopback access | **114/114 passed** | A remote socket ID absent from the local socket map receives private prompts through the scoped Socket.IO broadcast; a replaced lease receives no further private event. Real Redis delivery remains unverified. |
| F05 reverification with local `.env` and loopback access | **116/116 passed** | Same-room retries keep one command handler; player/display switches leave old rooms; concurrent first joins share one engine load. Closed-engine eviction runs periodically but was not timed in a test. |
| F06–F09 reverification with local `.env` and loopback access | **120/120 passed** | Tests cover reversed arrival of nine reserved seats, HTTP snapshot recovery and exact expiry, unrenewed connected lease cleanup, and score takeover without a new command. No process kill, live Cosmos, or multi-instance run was used. |
| Python dependency installation | Passed after network escalation | Installed `Quiplashnn1c23/requirements.txt` into existing `.venv`. |
| `.venv/bin/python -m unittest discover -s Quiplashnn1c23/tests` | **86/86 passed** | Python 3.14.8; these tests use mocked external dependencies. |
| `.venv/bin/python -m pip check` | Passed | No broken installed dependency requirements. |
| Targeted in-memory failure probes | **Four defects reproduced** | Fresh-room startup; failed-write retry; HTTP/game membership divergence; reconnect at exact expiry. Details below. |
| `npm run deploy:preflight` | **Failed** | Missing nine required variables listed under deployment work below. |
| `docker info --format '{{.ServerVersion}}'` | Failed | Docker daemon socket absent. Image build/startup was not verified. |
| `git diff --check` | Passed before report creation; rechecked for delivery | Formatting check only. |
| Live Azure/Cosmos, Redis, GAE, browser acceptance | **Not verified in this audit** | Historical sprint statements about 13 accounts, zero rooms, and zero plaintext fields are not current external-state proof. |

The successful Node run used these explicitly non-secret fixture values:

```sh
AZURE_COSMOS_DB_CONNECTION_STRING='AccountEndpoint=https://cosmos.example;AccountKey=c2VjcmV0;' \
DATABASE_NAME=quiplash \
SESSION_JWT_SECRET=audit-only-secret-at-least-32-bytes \
APP_ORIGIN=http://localhost:8080 npm test
```

Test logs from this audit are in `/tmp/quiplash-audit-node.log`, `/tmp/quiplash-audit-node-configured.log`, and `/tmp/quiplash-audit-python.log`. Temporary files are not durable repository artifacts. The conclusions and reproduction descriptions are retained here.

## Findings and required fixes

### F01 — Fixed and locally reverified: a newly created room could not initialize its game

**Reproduced.** `server/src/modules/room-service.js:create` creates `room.state` but no `room.gameState`. `loadGameState` returns `{ state: undefined, etag }`. In `server/main.js:24`, `initialState?.state ?? initialState` selects that wrapper object, rather than a new game state. The loop at line 144 then throws `state.players is not iterable`.

Reproduction: call `attachGame` with `sessions: {}`, a room ID, and `initialState: { state: undefined, etag: '1' }`, using EventEmitter socket/display stubs. This produced the exception above. It matches the shape returned for a newly created room.

**Fix:** explicitly distinguish a snapshot wrapper from a game state and initialize missing game state. Preserve the snapshot ETag. Add an integration test that creates a real room-service document, joins it through the room socket path, and receives the lobby successfully. Existing snapshot tests generally start with an initialized game state and miss this path.

**Reverification (20 December 2026):** `attachGame` now reads the snapshot's `state` field even when it is undefined, so `restoreGameState` creates a lobby while retaining the wrapper ETag. The new `test/room-service.test.js` case creates a room with the real room service, joins it through `game:room:join`, receives the lobby, and confirms the game snapshot was saved. Targeted test passed; the configured full Node suite passed **111/111** with loopback access. This verifies the local path, not a live browser, Cosmos, or multi-instance deployment.

### F02 — Fixed and locally reverified: browser transport mismatch

**Original finding, source-reviewed against the installed client bundle.** `app.js:34` configured `transports: ['websocket']`, but `public/game.js:276` called `io()` and `public/display.js:29` called `io('/display')` without options. The served Socket.IO client defaults to polling first (`node_modules/socket.io/client-dist/socket.io.js:1734`); trying all transports after failure is conditional at line 2210.

**Fix:** configure WebSocket-only transport in both browser initializers, consistent with the sprint. Test an actual client connection to the configured server, including `/display`. HTML string assertions in `test/game-page.test.js` do not verify this behavior.

**Reverification (20 December 2026):** Both browser initializers now pass `transports: ['websocket']`, matching `app.js`. The served-script test checks both settings. A protocol-level integration test connects to the game and display namespaces over WebSocket with the configured Origin. The full Node suite passed **112/112**. An actual browser session and deployed instance remain unverified.

### F03 — Fixed and locally reverified: a failed write could become a false successful acknowledgement

**Original finding, reproduced.** `server/main.js:212` recorded a successful receipt in memory before saving. Its error handler reloaded state only for `409`. If a write failed with `503` without changing the stored ETag, the next command read the same ETag and kept the dirty local state. `findGameOperation` then returned the uncommitted receipt as success.

Reproduction: initialize a persisted answer-phase room; successfully log in; inject a `503` into snapshot saving; submit an answer twice with the same key. The first result is failure, the retry is `ok: true`, and the persisted document still has no answer. Executed with assertions in `/tmp/quiplash-audit-repro.cjs`.

**Original recommendation:** keep committed state separate from candidate mutations, or invalidate/reload the local state after every uncertain write before replaying receipts. A failed reload must fail closed. Test known failed writes and lost responses after successful writes separately.

**Reverification (20 December 2026):** The engine now invalidates its local state after any save error, reloads the authoritative snapshot before replaying a receipt, and refuses further saves until it can reload. A regression test injects a `503` on an answer save, confirms no answer was stored, then retries with the same key and confirms the answer is committed. The full Node suite passed **113/113**. Multi-worker behavior and other storage failure classes remain unverified.

### F04 — Fixed locally; distributed delivery unverified: private assignments were local to the publishing worker

**Original finding, source-reviewed.** Public events used `io.to(roomId).emit` in `attachRoomGames`, so the Redis adapter could distribute them. However, `broadcast` iterated the engine's process-local `connections` map and looked up sockets in `io.sockets.sockets`. It sent `game:private` directly to local sockets only.

Trigger: players occupy different workers; the host starts a round on one worker. Remote players may see the public answer phase without receiving their private prompts. This matters even with one GAE instance because Supervisor starts two workers.

**Fix:** distribute private state to the current persisted socket leases through the adapter, or introduce a reliable cross-worker refresh path. Add a two-worker test that verifies each player's assignments, submitted-answer removal, vote state, and reconnect restoration.

**Reverification (20 December 2026):** `broadcast` now addresses connected members by their saved `connectionLeaseId`; the room-scoped IO routes that socket ID through `io.to(...)`, which the Redis adapter can distribute. A focused test delivers a private prompt when the socket is absent from the worker's local socket map and verifies that an old lease receives no further event. The full Node suite passed **114/114**. Real Redis, two-worker delivery and reconnect behavior remain unverified.

### F05 — Fixed locally: joining rooms accumulated subscriptions and command handlers

**Original finding, source-reviewed.** The server joined a Socket.IO room and called `game.connect(socket)` on every join request. A same-room retry attached handlers again; switching rooms left old subscriptions and middleware. Display joins also left the old room subscribed.

`gameFor` also cached the engine only after an awaited load, so concurrent first joins could build separate engines for one room on the same worker. The `games` map had no eviction for closed rooms.

**Fix:** make attachment idempotent, define one active room per socket, detach old handlers/subscriptions on transitions, and cache in-progress engine creation. Test duplicate joins, lost-ack retries, concurrent first joins, and room switching for players and displays. Add bounded cache cleanup for closed rooms.

**Reverification (20 December 2026):** Room attachment now keeps one handler set per socket and removes it when switching rooms; player and display sockets leave the previous room. Engine creation is cached as an in-progress promise, and a periodic check evicts closed rooms. Tests cover same-key retry, player/display switches, and concurrent first joins. The full Node suite passed **116/116**. Timed eviction and live multi-instance behavior remain unverified.

### F06 — Fixed locally: HTTP seat allocation was not authoritative for game admission

**Source-reviewed.** `room-service.js:join` allocates roles in `room.state`. Game login separately calls `addMember` on `gameState` (`server/main.js`, auth login handler; `server/src/game/game-state.js:addMember`) and recalculates the role from socket arrival order. It does not honor the persisted member's allocated role. The socket acknowledgement reports the role from `rooms.join`, while private game state can report a different role.

Trigger now that F01 is fixed: nine HTTP joins reserve eight players and one audience member; the audience socket connects before the reserved players. The empty game roster admits it as a player. Membership synchronization can then retain pending reserved seats alongside this extra player. Unit tests verify HTTP allocation and game allocation separately, not this combined path.

**Fix:** initialize/admit game members from authoritative reservations and preserve audience roles. Test nine HTTP joins followed by reversed/interleaved socket arrivals and verify both persisted representations and all returned roles.

**Reverification (20 December 2026):** Game snapshot loads now seed missing members from the persisted room reservations. Nine HTTP joins followed by reverse socket arrival retain eight player roles and one audience role in both representations. The full Node suite passed **120/120**.

### F07 — Fixed locally: HTTP recovery updated the wrong state and accepted the expiry boundary

**Reproduced.** `room-service.js:updateMember` changes only `room.state`; gameplay loads `room.gameState`. An HTTP disconnect reports success while the game snapshot remains connected. Later synchronization overwrites that HTTP membership change from the game snapshot. HTTP reconnect uses `< now` at line 213, whereas the acceptance criterion and socket path reject `<= now`.

Reproduction: seed both states with a connected player, call `disconnect`, and observe `room.state.players[0].connected === false` but `room.gameState.players[0].connected === true`. Separately, set a deadline of 1000 and call `reconnect(..., 1000)`; it succeeds. Both checks ran with assertions.

**Fix:** share one authoritative ETag-guarded transition across HTTP, sockets, and cleanup, including lease changes and receipts. Reject recovery at the exact deadline. Test each entry point against the same persisted state.

**Reverification (20 December 2026):** HTTP disconnect/reconnect now update the room and game snapshot in one ETag replacement, clear stale socket leases, and reject reconnect at the exact deadline. The new test checks both representations. Cross-instance recovery remains unverified.

### F08 — Fixed locally; hard-crash acceptance unverified: connected reservations lacked expiry

**Source-reviewed.** Login persists `connected: true` and a socket ID as the lease, but no expiring heartbeat. Reconnect deadlines are written by disconnect callbacks. A terminated process cannot run those callbacks. `expireAllReservations` searches disconnected members with deadlines or empty rooms; it cannot expire a stale connected player left by a crashed worker.

Consequences include a host that never transfers, seats that never free, and reconnection after more than five minutes because the stored player still appears connected. Persisted socket fencing prevents a replaced socket from mutating, but does not detect a dead worker.

**Fix:** add a durable liveness/expiry policy for connected leases and test forced process termination, not only graceful disconnect. Confirm host transfer, abandoned-room TTL, and before/at/after-five-minute behavior.

**Reverification (20 December 2026):** Socket login persists a five-minute connected lease and renews it each minute while the worker runs. Cleanup expires an unrenewed lease, removes the lobby member, and closes an empty room. A local test simulates stopped renewal and checks the exact expiry boundary. A forced process termination and live Cosmos cleanup remain unverified.

### F09 — Fixed locally: final-score recovery stalled after lease contention

**Source-reviewed.** On engine load, `completePendingScorePersistence` is attempted once. If another worker owns the unexpired lease, it returns without scheduling a retry (`server/main.js:237–250`, startup resume near line 736). The periodic cleanup does not recover pending scores. A browser's new login operation can also be rejected while pending score work exists (`registerCommand`, lines 113–128).

Trigger: a worker claims scores and dies; a new engine loads before lease expiry. It declines the claim and has no automatic retry when the lease expires. Recovery depends on another suitable trigger rather than durable scheduled recovery. AI round work has retry scheduling, but final scores do not.

**Fix:** schedule retry/takeover or sweep pending score jobs independently of player commands. Test crash-after-claim, engine load before expiry, eventual completion without a fresh command, and no double scoring.

**Reverification (20 December 2026):** A loaded engine now schedules a retry after the competing lease expires and resumes pending scores without another player command. A local test verifies takeover and one score award. A real worker crash and live backend award remain unverified.

### F10 — Partial: prompt deletion policy needs an admin/moderation decision

**Source-reviewed.** Prompt creation/status and score updates verify the signed Node identity. `Quiplashnn1c23/function_app.py:985` deletes prompts using only a body-supplied username and Function-key authorization; it does not verify owner identity or require an idempotency key. Repeating deletion can also delete prompts created after the original request. Moderation uses a keyed durable operation but no signed service identity. These routes are not currently exposed by a browser caller; the narrower implemented boundary should be documented explicitly.

Prompt deletion is left open as a policy decision: it should be explicitly admin-only or owned by prompt regulation/moderation before its authorization contract is changed. It is not currently exposed by a browser caller. Moderation continues to use the existing service operation path.

Refresh and logout now use their validated idempotency keys in ETag-conditional session writes. Refresh stores the issued-at value and returns the same token on retry. Logout records its operation identity; the same key replays successfully while a different key after revocation returns `409`.

**Reverification (20 December 2026):** Session-store, service, and HTTP route tests cover refresh replay, logout replay, and changed logout keys. Prompt deletion remains deliberately unresolved pending the admin/moderation policy choice.

### F11 — High: deployment preflight does not establish deployed configuration

**Source-reviewed and local preflight failure observed.** The preflight reads the shell and local `.env`. `.env` is excluded and the Dockerfile does not copy it. `npm run gdeploy` does not render/inject the checked values into a deployed manifest. The prompt service now uses `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_MODEL`, and `AZURE_OPENAI_API_VERSION` with the Azure OpenAI SDK. README documents Memorystore networking and Secret Manager access, but the app still has no Secret Manager startup loader.

The preflight now requires the four Azure OpenAI names above. Secret values are not printed. GAE deployment inputs and runtime availability are still unverified.

**Remaining work:** load versioned Secret Manager values at startup using the GAE runtime service account, or supply them through another approved deployment mechanism; validate effective runtime configuration without exposing values. Confirm matching service identity configuration on Node and Functions, container names/partition paths, Redis VPC access, and Azure service access. The Function app additionally needs its player/prompt containers and translation/moderation settings; Node preflight does not cover those. No secrets belong in Git or `app.yaml`.

### F12 — Medium: proxy, rate limiting, Redis failure, and deployment checks need completion

**Source-reviewed; real proxy behavior unverified.** nginx uses `$remote_addr` as the limit key and replaces `X-Forwarded-For` with that address. Behind another proxy this may be a shared proxy address, so per-IP limits may aggregate unrelated users. It replaces forwarded protocol with its own `$scheme` too. The sprint explicitly leaves the real GAE chain unverified.

Room-join and game-command Redis buckets use `session.playerId`, although the plan says per-session. Direct `game:room:join` uses the generic 60-command bucket rather than the HTTP join route's ten-attempt bucket. Anonymous display joins have no equivalent application packet limiter. WebSocket throttle responses are emitted but do not call `telemetry.record`, despite the general throttling-log claim. API telemetry drops route values containing `/` because `isSafeValue` does not allow that character.

Redis clients have no registered `error` listeners in `app.js`. Exercise connection errors and outages explicitly; an unhandled emitted error can terminate a worker. `/healthz` always returns success once listening and does not reflect later dependency loss. `scripts/check-deployment.cjs` constructs a raw WebSocket without the required browser Origin, so it does not match the server's handshake contract.

**Fix:** verify and configure the actual trusted proxy chain; align bucket identities and limits across entry points; complete throttle telemetry; handle Redis errors; define health semantics; and make the deployment check exercise an allowed-origin connection plus rejected origins. Test outages and reconnects in the container.

### F13 — Medium: display recovery and operation loading states have incomplete failure paths

**Source-reviewed.** `public/display.js` has no `connect` handler to rejoin its selected room after reconnect. Its join request has no acknowledgement timeout, so `joining` can stay true indefinitely. For player commands, `public/game.js:142` returns early when phase changes before processing the response/callback; this can leave a completed operation's key or draft unsettled. HTTP room/auth requests have no explicit request timeout.

Prompt translation polling exists in Node, but `prompt/status` is read-only: expired work resumes through another create request with the same key. Moderation polling/recovery exists as a Python API; there is no moderation progress UI or Node/browser moderation caller. These distinctions should be explicit rather than treating all polling checkboxes as completed browser workflows.

**Fix:** rejoin the display on reconnect, bound unknown-outcome waits, settle operation bookkeeping independently of phase rendering, and test draft retention plus retry behavior. Document the intended API-only moderation workflow or implement its required caller if user-facing progress is part of the scope.

### F14 — Medium: migration leases and long-lived documents need stronger safeguards

**Source-reviewed.** Both partition copy loops call their lease heartbeat after writing an item/checkpoint. Long target calls can outlive the lease before that check; target writes themselves are not fenced by lease ownership. Target verification does not renew the lease. The stored script checksum covers the top-level migration file, not the imported `migrations/lease.py`; the source checksum is kept in a local checkpoint, not the distributed status document. Existing tests cover ordinary resume/conflicts, not these long-running/takeover paths.

Room receipt maps, membership/join maps, submitted prompts, and permanent player score ledgers grow without a size budget or archival. The plan already notes this scaling risk. Active rooms use `ttl: -1`, so TTL does not bound growth during use.

**Fix:** test lease expiry during target writes and verification, renew/check ownership at appropriate boundaries, bind migration status to the intended source/target/version inputs, and define capacity limits/archival that retain idempotency guarantees. Preserve sources and backup verification during cutover.

### F15 — Medium: tests and documentation overstate current integration evidence

**Observed.** Plain `npm test` is environment-dependent because the page test imports configured production assembly. It passes only after this audit supplied dummy configuration. Local Node is 24 while `package.json` and Docker target 26. Python packages are not fully pinned and the local Python version is not proof of the deployed Function runtime. Most room tests stub middleware and storage and do not run the complete HTTP → socket → room-engine flow.

`SPRINT_PLAN.md` retains historical paragraphs claiming features remain absent after later sections mark them implemented. Only some historical sections are explicitly marked superseded. Earlier test totals (65, 90, 98, 104, 109, 110), Windows-only commands, and older environment claims are mixed into the active narrative. The current missing-variable result differs materially from the plan's “only Redis and service secret missing” description.

**Fix:** isolate test configuration, add real protocol and failure-path integration tests, run on deployment runtimes, and separate the active checklist from historical execution notes. Update validation statements with commands, runtime versions, scope, and timestamps.

## All four unchecked sprint tasks

These remain open. Historical counts are planning inputs, not a reason to skip fresh preflight.

| Plan line | Task | Work required before checking it off |
| --- | --- | --- |
| 78 | Normalized-account cutover | Verify a restorable backup; pause account and score writers; rerun status/plan against the intended account; inspect duplicates and current count rather than assume 13; apply the copy with the backup acknowledgement; verify full contents/counts and no plaintext; switch `PlayerContainerName` and `PlayerPartitionKeyPath`; test login, registration uniqueness, and score writes; retain source and document forward recovery. |
| 95 | Room partition cutover | Verify backup; pause all room writers including cleanup workers; rerun status/plan rather than assume zero rooms; copy to a TTL-enabled `/roomId` container; verify state, receipts, membership, and pending work; switch `RoomsContainerName` and `RoomPartitionKeyPath`; test create/join/recovery and ETag conflicts; retain source. |
| 137 | Private managed Redis | Provision the intended private endpoint/network access; supply runtime connection settings; validate reachability from both workers and intended instances; test shared counters, adapter delivery, failure handling, and reconnect; verify real client-IP handling. Local code requiring `REDIS_URL` is insufficient evidence. |
| 150 | Validated rollout between games | Fix blocking findings; build/run the image; validate configuration injection and Function deployment; run the complete integration/acceptance matrix below; use a controlled multi-instance test deployment; deploy/promote between games with rollback/forward-recovery procedures and monitoring. Keep production scaling gated until acceptance succeeds. |

## Additional work to complete or fix

- [x] F01: initialize a newly created room on its first socket join; local create/join/lobby test passes.
- [x] F02: browser transport settings match the server; both namespace WebSocket handshakes pass locally.
- [x] F03: prevent local replay of uncommitted receipts after a failed save; `503` regression and full Node suite pass. Other failure classes remain an acceptance gap.
- [x] F04: route private state to persisted socket leases through the Socket.IO adapter; local remote-socket simulation passes. Real Redis delivery remains an acceptance gap.
- [x] F05: attach each socket once, leave old player/display rooms, and share in-progress engine creation; local tests pass.
- [x] F06: seed game members from persisted seat reservations; reverse-arrival test passes.
- [x] F07: update both membership representations and reject exact expiry; local test passes.
- [x] F08: renew and expire connected leases; local stopped-renewal test passes. Forced process termination remains unverified.
- [x] F09: retry final-score work after a competing lease expires; local no-command test passes.
- [ ] F10: decide and enforce whether prompt deletion is admin-only or moderation-owned; refresh/logout durable replay is implemented.
- [ ] F11–F12: load runtime secrets securely, configure private Redis, and finish proxy, error, limiter, and deployment/health checks.
- [ ] F13: complete display reconnect, bounded loading states, phase-change settlement, and explicit polling workflow scope.
- [ ] F14: validate migration lease takeover during long operations and bound document/cache growth while preserving receipts.
- [ ] F15: make tests self-contained, validate deployment runtimes, and reconcile active sprint documentation with historical notes.
- [ ] Complete all four explicit unchecked rollout tasks above, with recorded evidence.

## Acceptance criteria audit

| Sprint criterion | Evidence | Current conclusion and missing acceptance |
| --- | --- | --- |
| Nine joins → eight players, one audience; room/private isolation | Reverse-arrival test verifies persisted seats in both representations; local room join, private routing, and switching pass | Local behavior supported; real distributed delivery and multi-instance browser acceptance remain unverified. |
| Equal passwords have distinct hashes; migrated login; no plaintext | Password and auth tests pass; storage code reviewed | Hash behavior supported locally. Current production data and migrated login remain unverified. |
| Invalid, expired, revoked, incorrectly signed JWT cannot mutate | Session tests exercise expiry, revocation and algorithm restrictions | Local authentication components supported. Complete HTTP/socket routes need live integration rejection checks. |
| Recovery before five minutes on another instance; reject at/after; Quit immediately | HTTP exact-boundary and stopped-renewal tests pass; graceful reconnect/quit tests pass | Local behavior supported; test hard crashes, lost Quit ack, and real cross-instance delivery. |
| Concurrent duplicate/lost ack/crash → one committed effect; changed input → 409 | Key/receipt, ETag, failed-save replay, join retry, and refresh/logout replay tests pass | Not achieved: prompt deletion policy under F10 and broader failure-class coverage. Test covered mutations with concurrent workers and response loss. |
| Scores never double-count; termination preserves state/pending work | Python award ledger and Node lease tests pass; F09 lease takeover resumes locally without a command | Component support only; real crash, backend award, and broader recovery acceptance remain open. |
| Loading settles, drafts survive, shared rate limits apply | Template assertions, limiter mocks, source review | Not accepted: F12–F13; require browser/network interruption and real Redis tests. The F02 transport handshake now passes locally. |
| Migration reruns/resume/conflicts reported | Migration unit tests pass | Deterministic ordinary cases supported; F14 plus actual backup/copy/cutover verification remain open. |
| Both suites, database integration, complete multi-instance browser game | 110 Node and 86 Python pass with stated environment | Unit gate passes conditionally; database and multi-instance browser gates remain unverified. |

## Scope and limits

This report verifies repository implementation and identifies what still needs completion; it does not claim to prove the live sprint complete. Current cloud identities, data counts, backups, service settings, deployed versions, and network connectivity were not inspected. No successful Docker build, browser game, real Redis test, or live Cosmos concurrency test is claimed. Existing functional authentication tests were run; this audit does not assess cryptographic algorithm strength.

The four targeted reproductions use isolated in-memory fixtures, not live user data. Findings marked source-reviewed describe concrete code paths but still need regression tests and runtime acceptance after correction. The report is the only intended repository change.

## Checkbox-by-checkbox traceability

The table below covers every checkbox in `SPRINT_PLAN.md` in source order. The line number refers to that unchanged plan at the reviewed revision. Keep checked implementation items only where their exact scope is supported; reopen or split entries marked partial/contradicted. All external rollout gates remain open until independently evidenced.

| Plan line | Original checkbox | Audit result | Evidence / required action |
| --- | --- | --- | --- |
| 11 | [x] Add PBKDF2-HMAC-SHA256 password hashing with 600,000 iterations, a random 16-byte salt, a versioned encoding, and constant-time comparison in `Quiplashnn1c23/utils/passwords.py`. | Supported locally | utils/passwords.py; test_passwords.py: configured derivation, salt, encoding and comparison behavior. |
| 12 | [x] Store `password_hash` instead of plaintext passwords for new registrations. | Supported locally | function_app.py:register_player and Player.py; test_player_register.py verifies hashed storage. |
| 13 | [x] Query login accounts by username and verify the stored hash in application code; remove password comparisons from database queries. | Supported locally | function_app.py:login_player; test_player_login.py: username lookup and application verification. |
| 14 | [x] Add four focused password tests and update registration/login tests for hashed storage. | Supported locally | test_passwords.py now has six tests; registration/login tests are included in the 86-test passing suite. |
| 15 | [x] Add an initial migration script, `migrations/password_hashes.py`, with `plan` and `apply`, explicit database/container arguments, backup acknowledgement, and conditional writes using ETags. Reruns skip accounts whose plaintext password has already been removed. | Supported locally; live apply unverified | migrations/password_hashes.py implements the stated CLI and ETag replacement; existing tests mainly cover configuration, not live migration. |
| 76 | [x] Separate registration input from stored account models. | Supported locally | RegistrationInput and Player are separate Pydantic models in utils/Player.py. |
| 77 | [x] Enforce new-account uniqueness with deterministic IDs based on case-folded usernames, and add a resumable migration to a `/normalized_username` partition with case-insensitive duplicate detection. | Partial | Deterministic casefolded new IDs and resumable migration exist; tests cover ASCII case duplicates. Login uses LOWER/lower rather than the casefold identity convention; add Unicode equivalence tests and use one normalization policy. |
| 78 | [ ] Verify a restorable backup and pause account/score writes, copy the 13-player snapshot, verify target counts, then explicitly switch the Function App container and partition settings. The read-only plan found no normalized-name duplicates; no live copy or cutover was run. | Open | Unchecked account cutover; complete the explicit task table above. |
| 79 | [x] Allow passwords of 8 to 128 characters without truncation in registration and the browser. | Supported locally | RegistrationInput and views/client.ejs enforce 8–128; boundary tests pass. No registration truncation found. |
| 80 | [x] Keep login errors generic and reduce account-enumeration timing differences with dummy PBKDF2 verification for unknown usernames; response text and verification work are aligned. | Supported locally | verify_login uses a dummy account hash; login response is generic; test_passwords.py verifies dummy work. No live timing measurement claimed. |
| 81 | [x] Require an Azure Function key for Python API routes; the Node API client sends it in the HTTP header. | Supported locally | All nine @app.route declarations use FUNCTION; server/shared/api-client.js sends x-functions-key for remote HTTPS; api-client tests pass. |
| 82 | [x] Derive Python prompt ownership and score authority from a timestamped HMAC identity signed by Node; signatures bind the route, exact request body, username, and idempotency key. Python uses the verified identity for owner/score lookups. | Partial | Creation/status and score identity bindings exist and tests pass. Prompt deletion/moderation have a narrower Function-key-only boundary: F10. |
| 83 | [x] Move browser registration, login, recovery, refresh, and logout to same-origin HTTP endpoints. | Supported in source; browser unverified | session-routes.js and public/game.js use same-origin auth HTTP endpoints; the F02 transport mismatch is fixed locally. Full browser recovery remains unverified. |
| 84 | [x] Issue JWTs using an established library and fixed algorithm allowlist, with player ID, session ID, issuer, audience, and expiry. | Supported locally | session-service.js uses jsonwebtoken, HS256 allowlist, sid/sub/iss/aud/exp; session tests pass. |
| 85 | [x] Store JWTs in `HttpOnly`, `Secure`, `SameSite=Lax` cookies in production; never put credentials or tokens in local storage. | Supported with HTTPS configuration | session-routes.js sets HttpOnly/SameSite=Lax and Secure from APP_ORIGIN. No browser token persistence found. Deployment origin/configuration remains F11. |
| 86 | [x] Use 15-minute JWTs, server-validated refresh, and a 24-hour absolute session lifetime. | Supported locally | 15-minute access and 24-hour absolute expiry in session-service.js; tests pass. Refresh requires a still-valid access token. |
| 87 | [x] Persist session validity; revoke sessions on logout and authenticate HTTP and WebSocket mutations. | Partial integration | Cosmos session store/revocation and per-packet authentication exist; session and HTTP tests pass. Local fresh-room socket join and WebSocket namespace handshakes pass; full browser authentication remains unverified. |
| 88 | [x] Validate HTTP and WebSocket origins and protect cookie-authenticated HTTP mutations against CSRF. | Supported in source/local HTTP tests | Exact Origin and custom mutation header checks exist; Socket.IO allowRequest checks Origin. Test actual allowed/rejected handshakes, including deployment checker: F12. |
| 92 | [x] Replace the active game path with room-scoped engines backed by Cosmos room snapshots. | Partial integration | Production routes select Cosmos room engines and the local fresh-room snapshot path now passes. Live Cosmos and multi-instance behavior remain unverified. |
| 93 | [x] Allocate six-character codes with collision retries and immutable internal room IDs. | Supported in source/local tests | room-service.js has six-character allocation, collision retries and code-derived immutable roomId; seeded creation is deterministic for retries. |
| 94 | [x] Support Cosmos room containers partitioned by immutable `/roomId`; room lookup uses the room code and ETag writes use the immutable key. New room IDs are deterministically derived from the random room code so duplicate code allocation conflicts atomically even in the new partition. | Supported locally; cutover unverified | Room service point reads/ETag writes support /roomId; partition test passes; live cutover is separately unchecked. |
| 95 | [ ] Verify a restorable backup and pause room writes, run the room partition copy, verify it, then switch `RoomsContainerName` and `RoomPartitionKeyPath`. The read-only plan found zero rooms; no target was created and the live container remains partitioned by `/code`. | Open | Unchecked room cutover; complete the explicit task table above. |
| 96 | [x] Scope broadcasts, private assignments, host actions, and shared display connections to their room. | Partial | Public room channels and private socket targeting exist; local player/display room-switch tests pass. Real Redis delivery remains unverified. |
| 97 | [x] Allocate eight seats atomically with ETag retries; new arrivals during play become audience and existing audience members are not promoted. | Supported locally | ETag seat allocation and reverse-arrival game admission preserve eight player roles and one audience role. Live concurrency remains unverified. |
| 98 | [x] Persist reconnect deadlines and connection leases in Cosmos and run ETag-conditional cleanup once per minute. Cleanup transfers host control and closes abandoned rooms with a 24-hour TTL; multi-instance behavior still needs live acceptance. | Supported locally; live gate open | Connected leases now renew and expire; HTTP recovery updates both snapshots. Forced process termination and live Cosmos remain unverified. |
| 99 | [x] Restore assignments and command results on any instance before expiry. New engines load the saved snapshot and every command refreshes the current ETag version before validation; multi-instance browser acceptance remains unverified. | Partial | Snapshots reload, private socket targeting and local score takeover pass. Real Redis and multi-instance browser delivery remain unverified. |
| 100 | [x] Persist a per-room connection lease and reject commands from replaced sockets after refreshing the latest ETag snapshot. Active cross-instance browser acceptance remains to be validated. | Supported locally; live gate open | registerCommand checks persisted connectionLeaseId; two-engine stale-socket and connected-lease expiry tests pass. Live cross-instance acceptance remains open. |
| 101 | [x] Transfer host control after reservation expiry or immediately on Quit. Empty or abandoned rooms receive a 24-hour TTL after reservation expiry. | Supported locally; crash gate open | Graceful Quit/expiry host transfer and unrenewed connected-lease cleanup pass. Forced worker termination remains unverified. |
| 105 | [x] Require keys or deterministic operation identities for all production HTTP and Socket.IO mutations. Registration, login/session creation, room create/join/disconnect/reconnect, refresh/logout, game commands, disconnect callbacks, and reservation expiry are keyed; covered browser retries reuse their keys. Multi-instance acceptance remains pending. | Partial | Refresh/logout keys now persist and replay session effects; prompt deletion authorization/idempotency scope remains under F10. Multi-instance acceptance remains open. |
| 106 | [x] Cover registration, login session creation, room create/join, prompt submission, answers, votes, host transitions, quitting, and final score persistence. | Partial | Named operations have key/receipt code; failed-save replay is fixed locally. Post-quit retry path needs integration validation. |
| 107 | [x] Scope receipts to stable player, operation, and room identity; store request fingerprints and results without credentials. | Supported for room commands | idempotency.js stores actor/event/hash/result in each room snapshot; prompt/score keys are stable. No raw credentials in inspected receipts. |
| 108 | [x] Return stored results on identical retries, `409` for changed input, and `400` for a missing key on covered operations. | Partial | Refresh/logout retry behavior is now keyed and tested; failed-save replay is fixed locally. Prompt deletion policy and broader failure classes remain open. |
| 109 | [x] Commit room game state and command receipts in one ETag-conditional room-document replacement. External prompt creates use deterministic IDs; score updates use player-document ETag writes and a saved pending-score operation. | Partial | State and receipts share an ETag document; external operations use durable identities. Failed-save local state is now reloaded before receipt replay. |
| 110 | [x] Pass stable downstream keys for prompt creation and final score awards so retries do not duplicate those effects. | Supported locally | submit-prompt.js forwards the key; persistFinalScores derives stable game/player award keys; Python duplicate-award tests pass. |
| 111 | [x] Retain receipts throughout an active room and for 24 hours after closure via the rooms container TTL; retain score-award deduplication in the player record without an expiry. | Partial operational evidence | Active room TTL -1 and closure TTL 86400 are present; score_awards has no expiry. Document growth remains F14; actual container TTL unverified. |
| 112 | [x] Return a stable operation ID and completed status for successful prompt creation; retries check the deterministic saved prompt before repeating translation. | Supported locally | create_prompt replays deterministic saved prompts and returns operationId/status; prompt creation tests pass. |
| 113 | [x] Persist AI round-preparation operations before calling Azure OpenAI; return a stable operation ID and pollable pending/completed/failed status; claim work with an ETag lease and resume after engine recovery. | Partial integration | Round preparation persists pending work, leases and pollable receipts; test passes. Local startup and private socket targeting pass; distributed and crash acceptance remain open. |
| 114 | [x] Persist prompt translation status before remote work; expose a signed poll route, use an expiring claim lease, and resume after a same-key retry. | Supported locally within stated retry model | acquire_prompt_operation persists/claims work; signed status route exists; same-key create resumes expired work. Status polling itself does not resume translation: F13. |
| 115 | [x] Persist in-progress moderation status, return operation IDs, cache completed results, and renew/fence workers using ETag leases. The status route can reclaim expired work. | Supported locally | Moderation claims/results/lease renewal/status takeover exist; moderation tests pass. API authorization scope is F10. |
| 116 | [x] Revalidate room version through ETag-conditional snapshot writes before committing delayed game results; stale snapshots are reloaded and rejected with `409` rather than replayed. | Supported locally | Snapshot conflicts reload and return 409; failed-save state is also reloaded before a retry. Other storage failure classes remain unverified. |
| 117 | [x] Claim pending final-score work with a five-minute ETag-conditional worker lease, verify ownership before clearing the durable operation, and fence expired workers. Score-award idempotency makes retries safe after partial external writes. | Supported locally; crash gate open | Score lease claims and ownership checks pass; automatic post-contention retry now passes locally. Real crash and backend award remain unverified. |
| 121 | [x] Convert all nine Python Function routes to async handlers and use the native async Cosmos client plus async HTTP for translation/moderation. | Supported locally | All nine handlers are async; native Cosmos aio and httpx async calls reviewed; async backend tests pass. |
| 122 | [x] Offload PBKDF2 hashing and verification to the bounded eight-worker executor. | Supported for worker count | database_call offloads synchronous work to an eight-worker ThreadPoolExecutor. The task submission queue is not bounded; do not interpret this as bounded request backlog. |
| 123 | [x] Acknowledge room gameplay commands after the room snapshot is committed. | Supported locally | Normal publish awaits save, and a `503` save followed by a same-key retry no longer acknowledges an uncommitted receipt. Other failure classes remain unverified. |
| 124 | [x] Add room creation/joining and room-specific display UI. | Partial | Welcome/create/join/display UI exists; local new-room startup and transport handshakes pass. Display reconnect remains F13. |
| 125 | [x] Replace the global gameplay loading flag with operation-specific states for login, room creation/joining, session/room recovery, prompt submission, each answer, voting, round transitions, and score finalization. | Partial | Operation-specific browser state and score-saving text exist; phase-change and timeout settlement gaps remain F13. |
| 126 | [x] Disable matching in-flight actions, preserve prompt/answer drafts on failure, and show accessible progress/retry messages, including session recovery and score saving. | Partial | Disabled matching actions, status roles, and draft state are present. Browser failure behavior is not tested end-to-end; F13. |
| 127 | [x] Treat covered room-command and create/join timeouts as unknown outcomes and retry with the same key. Completed prompt retries return the saved operation ID/status without translating again. | Partial | sessionStorage retains keys on covered unknown outcomes; backend completed prompt replay and local socket retry attachment pass. Phase-change early return still requires F13 work. |
| 128 | [x] Add durable in-progress status polling and lease-based recovery for AI round generation. | Supported as a component; integration pending | game:operation:status, browser resumeRoundOperation and round leases exist; local completion polling test passes. Cross-worker/browser acceptance remains open. |
| 129 | [x] Add durable in-progress status polling and lease-based recovery for prompt translation. | Supported as backend/Node polling | submit-prompt.js polls prompt/status; expired work requires same-key create retry. No detached browser polling workflow: F13. |
| 130 | [x] Add durable in-progress status polling and lease-based recovery for moderation. | Supported as API-only functionality | Python moderation/status can reclaim expired work; tests pass. No Node/browser moderation caller or UI found: F13. |
| 134 | [x] Add a GAE Flexible custom container with nginx on port 8080 and two internal Node workers (`Dockerfile`, `deploy/supervisord.conf`). | Source configuration present; build unverified | Dockerfile and Supervisor configure nginx:8080 plus Node:8081/8082. Docker daemon unavailable. |
| 135 | [x] Configure WebSocket upgrades, health checks, timeouts, process supervision, and graceful shutdown. Container build and GAE deployment still require environment validation. | Partial/unverified runtime | Upgrade headers, timeouts, supervision, shutdown and health paths exist. Runtime startup/outage/drain behavior not validated; F12. |
| 136 | [x] Use WebSocket-only Socket.IO transport and initialize the Redis adapter for cross-instance broadcasts when configured. | Supported locally; distributed integration unverified | Server and both browser scripts select WebSocket; both namespace handshakes and local private socket targeting pass. Real Redis propagation remains unverified. |
| 137 | [ ] Configure private managed Redis access and shared rate-limit counters. The code requires Redis in production, but this project has no provisioned Redis endpoint or private network configuration. | Open | Unchecked Redis provisioning/private access; complete explicit task table above. |
| 138 | [x] Start with configurable limits: five failed logins/account/15 minutes, 30 login attempts/IP/15 minutes, ten room-code attempts/session/minute, and 60 game commands/session/minute. | Partial | Default values and overrides exist; room/game buckets use playerId instead of session ID, and socket join does not use the ten-attempt bucket: F12. |
| 139 | [x] Add nginx HTTP/body-size limits and enforce shared Redis limits in Node, including established WebSocket messages. | Partial | nginx limit/body size and main-namespace Redis packet limiting exist; live enforcement and display/join entry-point parity remain F12. |
| 140 | [x] Return `429` with `Retry-After` from Node HTTP/Socket.IO limits and nginx; forwarding headers are trusted only from loopback nginx. Verify the real GAE proxy/client IP chain before relying on per-IP limits in production. | Partial | HTTP Retry-After and socket retryAfter exist; nginx returns 429. Actual client-IP/protocol chain remains unverified: F12. |
| 141 | [x] Record authentication failures, throttling, backend/gameplay latency, ETag retries/conflicts, and reconnect outcomes as structured logs. Telemetry accepts only whitelisted low-risk fields; usernames, room codes, bodies, keys, and tokens are excluded. | Partial | Structured whitelisted logs and tests exist; API operation names containing slash are dropped and socket throttles omit telemetry: F12. |
| 145 | [x] Extend partition migration scripts into versioned `status`, `plan`, and `apply` tooling with script/source checksums, an ETag-protected distributed migration lease, explicit environment selection, and resumable checkpoints. | Partial | Versioned status/plan/apply, checksums, checkpoints and ETag lease exist; long-operation fencing, verification renewal and complete provenance remain F14. |
| 146 | [x] Add shared room/session storage and prepare normalized-account migration. Live Cosmos room and account copy/cutover remains pending. | Source/local tests supported | session-store.js, room-service.js and normalized_usernames.py implement storage/preparation. Live copy/cutover explicitly remains open. |
| 147 | [x] Validate migration reruns, conflict handling, and interruption recovery in deterministic tests. Validate live data counts and plaintext removal after the user-run migration before cutover. | Partial | Deterministic copy resume/duplicate/lease tests pass; live counts/plaintext and long-call interruption scenarios remain unverified: F14. |
| 148 | [x] Set prompt container default TTL to `-1` in the shared-throughput restore so one-day operation records expire while normal prompt records remain non-expiring. | Supported in restore code | shared_throughput.py creates prompt container with default_ttl=-1; restore test passes. Current live TTL not verified. |
| 149 | [x] Require explicit backup acknowledgement before migration apply and document forward recovery without recreating plaintext passwords. Production backup verification remains an operator step. | Supported as tooling/documentation | Apply requires --backup-verified; README documents retained source and forward recovery. Actual restorability remains an operator gate. |
| 150 | [ ] Deploy between games after integration validation. Do not enable multiple instances while state remains process-local. | Open | Unchecked rollout; complete explicit task table and acceptance matrix above. |
