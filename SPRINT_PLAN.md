# Multiplayer security and scaling sprint

Last reviewed: 20 December 2026.

## Current status

The sprint is **not complete**. The latest implementation adds Cosmos ETag snapshots, durable room command and membership receipts, idempotent registration/login session creation/room create/join/disconnect/reconnect/refresh/logout, deterministic prompt creation, score-award deduplication, resumable and leased final-score work, leased and recoverable AI round-preparation operations with pollable status, durable prompt-translation and moderation operations with status polling and expiring leases, cross-instance stale-socket fencing, persisted reconnect cleanup, signed Node-to-Function identity for prompt and score mutations, and Redis-backed rate-limit hooks for HTTP auth, room joins, and Socket.IO packets. The browser keeps retry keys and pending round-operation IDs in session storage, restores the room welcome screen after login, and shows operation-specific progress for authentication, room actions, prompts, answers, votes, and round transitions without one global gameplay lock. A GAE Flexible custom image now contains nginx, two supervised Node workers, health checks, and graceful shutdown. Both partition migrations now have versioned status/plan/apply commands, source and script checksums, resumable checkpoints, and ETag-protected distributed leases. All nine Python Function routes use async handlers and the native async Cosmos client; an async read-only probe reached the configured account and counted 13 players. Translation/moderation use async HTTP, and PBKDF2 work is offloaded through a bounded executor. Remaining work is live Cosmos migration/cutover, managed Redis provisioning, and multi-instance deployment and acceptance. A read-only plan confirms zero plaintext password fields. No deployment has been performed by the agent.

### Finished implementation

- [x] Add PBKDF2-HMAC-SHA256 password hashing with 600,000 iterations, a random 16-byte salt, a versioned encoding, and constant-time comparison in `Quiplashnn1c23/utils/passwords.py`.
- [x] Store `password_hash` instead of plaintext passwords for new registrations.
- [x] Query login accounts by username and verify the stored hash in application code; remove password comparisons from database queries.
- [x] Add four focused password tests and update registration/login tests for hashed storage.
- [x] Add an initial migration script, `migrations/password_hashes.py`, with `plan` and `apply`, explicit database/container arguments, backup acknowledgement, and conditional writes using ETags. Reruns skip accounts whose plaintext password has already been removed.

These items describe code changes, not production readiness. The API changes and migration still need full Python and database integration validation.

### Existing behavior retained

- The first eight lobby participants become players; additional participants become audience.
- Participants joining after a game starts become audience.
- Room engines are process-local caches; Cosmos snapshots, memberships, command receipts, and reconnect deadlines are authoritative. The GAE image starts two Node workers behind nginx, while the deployment template remains at one GAE instance pending managed Redis setup and live failover validation.
- Reconnect reservations now last five minutes; browser recovery uses the session cookie.

### Validation completed

| Check | Result |
| --- | --- |
| `npm.cmd test` | 110 tests passed, including operation-specific recovery UI, telemetry, HMAC signing, room ETag operations, leased score recovery, durable round-operation recovery/status, prompt translation polling, deployment preflight, Cosmos startup readiness, and room creation recovery after a failed write. |
| Full Python test discovery | 86 tests passed, including async Cosmos/HTTP behavior, durable prompt translation/moderation claims and status recovery, stale-worker fencing, HMAC identity, and migration duplicate/resume checks. |
| JavaScript syntax checks | Passed for changed server and browser files |
| `git diff --check` | Passed; Git reports only line-ending normalization warnings |
| Async Cosmos connectivity | Read-only async client probe succeeded; aggregate player count is 13 |
| Migration status | Both normalized-account and room-partition versions report `not_started` |
| Python dependency consistency | `pip check` reports no broken requirements |
| GAE container image build | Not run successfully; Docker CLI is installed, but Docker Engine is unavailable in this environment |
| Azure deployment identity | Not verified; Azure CLI cannot read its profile from this sandbox |
| Password migration | Read-only plan reports zero player records still containing a plaintext `password` field |
| Normalized-account migration | Read-only plan: 13 source players and no normalized-username duplicates; no copy or cutover was run |
| Room-partition migration | Read-only plan: zero source room records; no copy or cutover was run |
| Multi-instance/browser acceptance tests | Not run |

Validation now uses the existing `.venv/Scripts/python.exe`. Node dependencies were installed successfully after an elevated network retry; npm reported zero vulnerabilities.

### Current execution update — 20 December 2026

- Implementation completed locally in this pass: versioned migration status/plan/apply commands, source and script checksums, resumable checkpoints, ETag-based migration leases with expiry recovery, durable ETag-claimed worker leases for final-score and AI round preparation, durable prompt-translation and moderation status/recovery, all nine Python Function routes converted to async handlers, and native async Cosmos plus HTTP access. PBKDF2 work uses a bounded executor. Room game commands use optimistic Cosmos ETags; a conflict reloads and broadcasts the authoritative snapshot, then rejects the stale command with `409` for caller revalidation. No stale command is blindly replayed.
- Verified in this pass: Node tests 104/104; Python tests 86/86; changed Python modules compile; migration scripts compile and both CLI help commands run; `pip check` reports no broken requirements; `git diff --check` passes (Git reports only line-ending normalization warnings).
- Current execution update: prompt creation writes a keyed pending operation before translation, claims it with a 60-second lease, returns a durable operation ID, and exposes a signed `prompt/status` route. Node polls with the same idempotency key; stale workers cannot replace a record after lease takeover. Prompt reads/deletes exclude operation markers. AI round preparation saves a pending operation before AI, returns its durable operation ID, supports authenticated status polling, claims work with a five-minute ETag lease, fences expired workers, and resumes pending work when a room engine loads. Moderation requires a key, persists fingerprinted operations, renews an ETag lease while calling Content Safety, caches completed results, and resumes expired work through its status route. The shared-throughput restore now sets the prompt container default TTL to `-1`, so one-day operation markers can expire without expiring prompt records.
- Read-only Cosmos preflight used the base `AZURE_COSMOS_DB_CONNECTION_STRING` explicitly: the async client connected and counted 13 players; the password plan found zero plaintext-password fields; the normalized-account plan found 13 player records and no case-insensitive duplicates; the room plan found zero rooms; both partition migration statuses report `not_started`. No Cosmos data was written.
- Still in execution: verify a restorable backup and pause writers before either partition apply; provision private Redis; complete GAE image/deployment and multi-instance browser acceptance. These remain open and are not represented as completed implementation.
- The agent has not changed Azure data or deployed the service. Password-field state and async Cosmos connectivity were independently checked through read-only commands. The workspace `.env` still lacks `REDIS_URL` and `SERVICE_IDENTITY_SECRET`; Azure CLI cannot read its profile here, and Docker Engine is not running.
- Added `npm run deploy:preflight` to validate required runtime configuration names, HTTPS URLs, Redis URL scheme, and signing-secret lengths without revealing values. Azure-side secret parity and service connectivity still require deployment credentials and live runtime checks.
- Added three focused tests for complete secure settings, missing variable reporting, and rejection of insecure or undersized configuration. All three pass. The local preflight still correctly fails because `REDIS_URL` and `SERVICE_IDENTITY_SECRET` are absent and `APP_ORIGIN` is the local development origin.
- Added read-only Cosmos startup readiness checks for the database, `sessions`, and configured room container. The Node listener now starts only after Redis and Cosmos checks succeed; two focused readiness tests pass. The full Node suite now passes 109/109.
- Wired the deploy preflight into `npm run gdeploy`. Verified the deploy command stops before invoking `gcloud` when required runtime configuration is missing; the current local environment still lacks `REDIS_URL` and `SERVICE_IDENTITY_SECRET` and uses a non-production `APP_ORIGIN`.
- Verified pending room reservation recovery after an injected storage failure using a fresh retry key: the stored operation is resumed, exactly one room is created, and the session reservation completes. Completed reservations still reject a second room. Targeted route and session-store tests pass (4/4); the full Node suite passes 110/110.
- Rechecked live rollout access: the read-only Node Cosmos readiness probe is blocked by sandbox egress (`EACCES` on the Cosmos HTTPS connection); `gcloud app describe` and Redis listing cannot open the external gcloud credential database; Docker Engine is unavailable. These checks made no cloud writes.

## Agreed plan and defaults

- Support multiple simultaneous rooms across multiple instances.
- Update the Python API and its Node callers together; preserving the old assignment tester contract is not required.
- Keep versioned migrations in this repository.
- Use six-character uppercase alphanumeric room codes, with case-insensitive joining and cryptographically secure random allocation.
- Reserve disconnected players' seats and unfinished turns for five minutes; explicit Quit releases the reservation immediately.
- Use PBKDF2-HMAC-SHA256 for passwords, not a single SHA256 digest.
- Use Cosmos DB for authoritative room state and durable operations; Redis for cross-instance broadcasts and rate limits.
- Run nginx in each GAE Flexible custom container to balance two Node workers; GAE balances traffic across at least two instances.

## Unfinished implementation

### 1. Authentication and backend security

- [x] Separate registration input from stored account models.
- [x] Enforce new-account uniqueness with deterministic IDs based on case-folded usernames, and add a resumable migration to a `/normalized_username` partition with case-insensitive duplicate detection.
- [ ] Verify a restorable backup and pause account/score writes, copy the 13-player snapshot, verify target counts, then explicitly switch the Function App container and partition settings. The read-only plan found no normalized-name duplicates; no live copy or cutover was run.
- [x] Allow passwords of 8 to 128 characters without truncation in registration and the browser.
- [x] Keep login errors generic and reduce account-enumeration timing differences with dummy PBKDF2 verification for unknown usernames; response text and verification work are aligned.
- [x] Require an Azure Function key for Python API routes; the Node API client sends it in the HTTP header.
- [x] Derive Python prompt ownership and score authority from a timestamped HMAC identity signed by Node; signatures bind the route, exact request body, username, and idempotency key. Python uses the verified identity for owner/score lookups.
- [x] Move browser registration, login, recovery, refresh, and logout to same-origin HTTP endpoints.
- [x] Issue JWTs using an established library and fixed algorithm allowlist, with player ID, session ID, issuer, audience, and expiry.
- [x] Store JWTs in `HttpOnly`, `Secure`, `SameSite=Lax` cookies in production; never put credentials or tokens in local storage.
- [x] Use 15-minute JWTs, server-validated refresh, and a 24-hour absolute session lifetime.
- [x] Persist session validity; revoke sessions on logout and authenticate HTTP and WebSocket mutations.
- [x] Validate HTTP and WebSocket origins and protect cookie-authenticated HTTP mutations against CSRF.

### 2. Shared rooms and five-minute recovery

- [x] Replace the active game path with room-scoped engines backed by Cosmos room snapshots.
- [x] Allocate six-character codes with collision retries and immutable internal room IDs.
- [x] Support Cosmos room containers partitioned by immutable `/roomId`; room lookup uses the room code and ETag writes use the immutable key. New room IDs are deterministically derived from the random room code so duplicate code allocation conflicts atomically even in the new partition.
- [ ] Verify a restorable backup and pause room writes, run the room partition copy, verify it, then switch `RoomsContainerName` and `RoomPartitionKeyPath`. The read-only plan found zero rooms; no target was created and the live container remains partitioned by `/code`.
- [x] Scope broadcasts, private assignments, host actions, and shared display connections to their room.
- [x] Allocate eight seats atomically with ETag retries; new arrivals during play become audience and existing audience members are not promoted.
- [x] Persist reconnect deadlines and connection leases in Cosmos and run ETag-conditional cleanup once per minute. Cleanup transfers host control and closes abandoned rooms with a 24-hour TTL; multi-instance behavior still needs live acceptance.
- [x] Restore assignments and command results on any instance before expiry. New engines load the saved snapshot and every command refreshes the current ETag version before validation; multi-instance browser acceptance remains unverified.
- [x] Persist a per-room connection lease and reject commands from replaced sockets after refreshing the latest ETag snapshot. Active cross-instance browser acceptance remains to be validated.
- [x] Transfer host control after reservation expiry or immediately on Quit. Empty or abandoned rooms receive a 24-hour TTL after reservation expiry.

### 3. Idempotency and durable work

- [x] Require keys or deterministic operation identities for all production HTTP and Socket.IO mutations. Registration, login/session creation, room create/join/disconnect/reconnect, refresh/logout, game commands, disconnect callbacks, and reservation expiry are keyed; covered browser retries reuse their keys. Multi-instance acceptance remains pending.
- [x] Cover registration, login session creation, room create/join, prompt submission, answers, votes, host transitions, quitting, and final score persistence.
- [x] Scope receipts to stable player, operation, and room identity; store request fingerprints and results without credentials.
- [x] Return stored results on identical retries, `409` for changed input, and `400` for a missing key on covered operations.
- [x] Commit room game state and command receipts in one ETag-conditional room-document replacement. External prompt creates use deterministic IDs; score updates use player-document ETag writes and a saved pending-score operation.
- [x] Pass stable downstream keys for prompt creation and final score awards so retries do not duplicate those effects.
- [x] Retain receipts throughout an active room and for 24 hours after closure via the rooms container TTL; retain score-award deduplication in the player record without an expiry.
- [x] Return a stable operation ID and completed status for successful prompt creation; retries check the deterministic saved prompt before repeating translation.
- [x] Persist AI round-preparation operations before calling Azure OpenAI; return a stable operation ID and pollable pending/completed/failed status; claim work with an ETag lease and resume after engine recovery.
- [x] Persist prompt translation status before remote work; expose a signed poll route, use an expiring claim lease, and resume after a same-key retry.
- [x] Persist in-progress moderation status, return operation IDs, cache completed results, and renew/fence workers using ETag leases. The status route can reclaim expired work.
- [x] Revalidate room version through ETag-conditional snapshot writes before committing delayed game results; stale snapshots are reloaded and rejected with `409` rather than replayed.
- [x] Claim pending final-score work with a five-minute ETag-conditional worker lease, verify ownership before clearing the durable operation, and fence expired workers. Score-award idempotency makes retries safe after partial external writes.

### 4. Async backend and loading UI

- [x] Convert all nine Python Function routes to async handlers and use the native async Cosmos client plus async HTTP for translation/moderation.
- [x] Offload PBKDF2 hashing and verification to the bounded eight-worker executor.
- [x] Acknowledge room gameplay commands after the room snapshot is committed.
- [x] Add room creation/joining and room-specific display UI.
- [x] Replace the global gameplay loading flag with operation-specific states for login, room creation/joining, session/room recovery, prompt submission, each answer, voting, round transitions, and score finalization.
- [x] Disable matching in-flight actions, preserve prompt/answer drafts on failure, and show accessible progress/retry messages, including session recovery and score saving.
- [x] Treat covered room-command and create/join timeouts as unknown outcomes and retry with the same key. Completed prompt retries return the saved operation ID/status without translating again.
- [x] Add durable in-progress status polling and lease-based recovery for AI round generation.
- [x] Add durable in-progress status polling and lease-based recovery for prompt translation.
- [x] Add durable in-progress status polling and lease-based recovery for moderation.

### 5. nginx, GAE, Redis, and rate limiting

- [x] Add a GAE Flexible custom container with nginx on port 8080 and two internal Node workers (`Dockerfile`, `deploy/supervisord.conf`).
- [x] Configure WebSocket upgrades, health checks, timeouts, process supervision, and graceful shutdown. Container build and GAE deployment still require environment validation.
- [x] Use WebSocket-only Socket.IO transport and initialize the Redis adapter for cross-instance broadcasts when configured.
- [ ] Configure private managed Redis access and shared rate-limit counters. The code requires Redis in production, but this project has no provisioned Redis endpoint or private network configuration.
- [x] Start with configurable limits: five failed logins/account/15 minutes, 30 login attempts/IP/15 minutes, ten room-code attempts/session/minute, and 60 game commands/session/minute.
- [x] Add nginx HTTP/body-size limits and enforce shared Redis limits in Node, including established WebSocket messages.
- [x] Return `429` with `Retry-After` from Node HTTP/Socket.IO limits and nginx; forwarding headers are trusted only from loopback nginx. Verify the real GAE proxy/client IP chain before relying on per-IP limits in production.
- [x] Record authentication failures, throttling, backend/gameplay latency, ETag retries/conflicts, and reconnect outcomes as structured logs. Telemetry accepts only whitelisted low-risk fields; usernames, room codes, bodies, keys, and tokens are excluded.

### 6. Migration framework and rollout

- [x] Extend partition migration scripts into versioned `status`, `plan`, and `apply` tooling with script/source checksums, an ETag-protected distributed migration lease, explicit environment selection, and resumable checkpoints.
- [x] Add shared room/session storage and prepare normalized-account migration. Live Cosmos room and account copy/cutover remains pending.
- [x] Validate migration reruns, conflict handling, and interruption recovery in deterministic tests. Validate live data counts and plaintext removal after the user-run migration before cutover.
- [x] Set prompt container default TTL to `-1` in the shared-throughput restore so one-day operation records expire while normal prompt records remain non-expiring.
- [x] Require explicit backup acknowledgement before migration apply and document forward recovery without recreating plaintext passwords. Production backup verification remains an operator step.
- [ ] Deploy between games after integration validation. Do not enable multiple instances while state remains process-local.

The Node runtime and Python Function App must be configured with the same `SERVICE_IDENTITY_SECRET` before prompt submission or score persistence is enabled. It is not present in this workspace's environment and has not been deployed.

## Implementation order

1. Install test dependencies, finish authentication boundaries and migrations, and validate the Python API.
2. Add HTTP sessions, JWT cookies, shared rooms, atomic membership, and recovery.
3. Add idempotency receipts, durable jobs, and reliable score persistence.
4. Wire room-aware UI, loading states, and retries.
5. Add nginx/Redis deployment, validate multiple instances, and prepare rollout.

## Acceptance criteria

- Nine concurrent joins yield exactly eight players and one audience member; separate rooms never share game state or private assignments.
- Equal passwords have distinct hashes; migrated accounts can log in; stored plaintext is absent.
- Invalid, expired, revoked, or incorrectly signed JWTs cannot mutate state.
- Recovery before five minutes restores the unfinished turn on another instance; recovery at or after expiry fails; Quit releases immediately.
- Concurrent duplicates, lost acknowledgements, and worker crashes produce one committed effect. Changed input under a reused key returns `409`.
- Score retries never double-count; terminating a worker or instance preserves committed state and pending work.
- Loading states settle on success/failure and preserve drafts; rate limits apply across instances and WebSocket connections.
- Migrations rerun safely, resume after interruption, and report conflicting accounts before cutover.
- Node and Python suites, database integration tests, and a complete multi-instance browser game pass.

## Deployment constraint

The read-only password migration plan found no legacy plaintext `password` fields in the configured player container. Existing login requires hashed credentials; never roll back to plaintext storage. The normalized-account and room partition cutovers remain unapplied. The sprint remains incomplete and is not production-ready.

## Latest implementation update

### 19 December: service identity binding

- Prompt creation and score updates now require `X-Quiplash-Service-Identity`, a 60-second HMAC assertion signed by Node.
- The signature binds HTTP method, route, exact body bytes, idempotency key, username, and timestamp. Python verifies it with constant-time comparison, checks the body identity, and uses that verified identity for player/prompt ownership queries.
- Missing or invalid identity fails closed before Cosmos lookups. Node refuses to sign if `SERVICE_IDENTITY_SECRET` is missing or shorter than 32 bytes. Node and Azure Function runtime configuration must use the same secret; it is not configured or deployed in this workspace.
- The GAE `Dockerfile` was excluded by `.gitignore`; removed that ignore rule so the custom image can be included in the repo. README now describes the two-worker image and required runtime secrets.
- `npm.cmd test`: 96 passed. Python suite: 68 passed. Syntax and diff checks passed. Container build remains unverified because Docker Engine is unavailable.

### 19 December: migration framework and optimistic concurrency hardening

- Added a `migration_state` Cosmos container helper and an ETag-conditional five-minute lease for each versioned migration. The lease prevents concurrent apply runs, records `running`, `interrupted`, or `complete`, renews during long copies, and refuses checksum drift under an existing version ID.
- Added `status` to both partition migrations. `plan` remains read-only; `apply` requires explicit backup acknowledgement, retains the source, and uses a resumable local checkpoint bound to the full source snapshot checksum.
- Added lease tests for concurrent ownership, completion, checksum pinning, and not-started status. No live Cosmos migration was run.
- Validation: Node suite 98 passed; Python suite 76 passed; migration scripts compile and both CLI help commands work. Docker image build and live migration remain unverified.

### 19 December: normalized username migration preparation

- New registrations store `normalized_username` while preserving stable player IDs. Player point reads select `/id` or `/normalized_username` through `PlayerPartitionKeyPath`.
- Added `migrations/normalized_usernames.py` with explicit environment-specific Cosmos connection selection, plan/apply commands, duplicate detection, source fingerprints, resumable local checkpoints, target verification, and source preservation.
- Added migration duplicate/resume tests and normalized-partition routing tests. No database mutation was performed. Live duplicate review and application cutover remain pending.

### 19 December: immutable room partition preparation

- Room persistence now supports a `/roomId` partition, including code lookup, membership ETag writes, and game snapshot ETag writes. New room IDs are derived deterministically from the randomly allocated code, keeping code collision detection atomic within the room partition.
- Added `migrations/room_partition.py` to copy and verify complete room state into a TTL-enabled `/roomId` container, with duplicate detection, explicit environment selection, source fingerprinting, resumable checkpoints, and source preservation.
- Added room persistence and copy migration tests. The live rooms container remains partitioned by `/code`; no live copy or switch was run. Redis and multi-instance acceptance remain open.

### 19 December: structured operational telemetry and recovery UI

- Added whitelisted structured telemetry for Node-to-Function request latency/results, Socket.IO operation latency/results, HTTP throttles, ETag conflicts/retries, login failures, and recovery outcomes.
- Python score ETag retry/failure logging contains only operation and attempt data. Telemetry tests confirm usernames and tokens are dropped.
- Browser recovery now has explicit progress and failure status for cookie validation, room rejoin, and refresh; the final round distinguishes score persistence from ordinary round saving.
- Focused UI/telemetry/room suite: 24 passed. Python suite: 71 passed. Full Node suite: 98 passed. Syntax checks and diff check passed. Container image build and live migrations are still unverified.

- Unknown-account login now performs a dummy password derivation; oversized login passwords are rejected before hashing.
- Installed JWT, Cosmos, cookie, Redis, and Socket.IO Redis adapter dependencies. Session/room integration remains unfinished.
- Local `.env` now selects the existing Azure Function App. Remote API requests attach `AZURE_FUNCTION_API_KEY` in `x-functions-key`, require HTTPS, and reject redirects. Loopback test requests omit the key.
- Azure client/auth focused tests: 13 passed. No key values were written into tracked files.
- Live Azure connectivity check: empty login returned the expected HTTP 400 application response using the Function-key header; no account mutation was performed.

## Persistent session implementation (not yet activated)

- Added `session-service.js`: HS256 JWTs with fixed issuer/audience, 15-minute access expiry, 24-hour absolute lifetime, stable player identity, server-side revocation, and storage error propagation.
- Added `session-store.js`: Cosmos adapter for creation, lookup, and revocation using a `sessions` container partitioned by `/id`.
- Added `session-routes.js`: HTTP registration/login, session lookup, refresh, and logout; HttpOnly/SameSite cookies, HTTPS Secure cookies, no-store responses, exact Origin checks, and a required custom header on mutations.
- Added `session-config.js`: explicit configuration validation and Cosmos client construction.
- Added `scripts/create-session-container.cjs DATABASE_NAME` to provision and validate the sessions container with TTL. This script has not been run against Azure.
- Python login now returns stable `player.id` and canonical `player.username`; the Node auth adapter preserves that identity. The updated Function code has not been deployed by the agent.
- Eight new session tests pass. Full validation: 65 Node tests and 43 Python tests passed.

### Next integration steps

1. Confirm the Cosmos database name used for the completed password migration (requested from the user).
2. Configure `COSMOS_DATABASE`, `APP_ORIGIN` (for local development, `http://localhost:8080`), and a cryptographically random `SESSION_JWT_SECRET` of at least 32 bytes. Keep secrets out of tracked files. The existing `AZURE_COSMOS_DB_CONNECTION_STRING` is reused.
3. Provision the sessions container and deploy the updated Python login response.
4. Mount HTTP routes and replace browser/Socket.IO password login with cookie-authenticated session attachment; validate active sessions on every mutation and WebSocket Origin on connection.
5. Add automatic refresh while the token remains valid. Expired tokens require login; five-minute game recovery is a separate membership deadline and is not implemented yet.

Superseded by the 18 December integration update below. The app now requires persistent sessions; the live storage setup remains blocked.

## 18 December: application integration and Azure blocker

Implemented:

- Configuration now uses the user-provided `DATABASE_NAME=quiplash`; existing `PLAYER_CONTAINER_NAME=player` and `PROMPT_CONTAINER_NAME=prompt` values are preserved.
- Generated a local JWT signing secret without printing it and configured `APP_ORIGIN=http://localhost:8080` in ignored `.env`.
- Mounted `/auth` routes. Browser registration/login use HTTP; Socket.IO commands authenticate the cookie against persisted sessions. Origin checks protect socket handshakes; replaced sockets cannot mutate the game.
- Browser reconnect restores authentication from the cookie. Refresh occurs every ten minutes; Quit calls HTTP logout after leaving.
- Extended game membership reservations to five minutes and updated expiry-boundary tests and UI wording.
- Updated the player-opening script to use HTTP registration.
- Full Node suite: 65 passed. Live multi-instance recovery remains unimplemented because game state is still process-local.

Azure rejected creating the `sessions` container with HTTP 400: the account cap is 1,000 RU/s and the new container would raise total provisioned throughput to 1,200 RU/s. No throughput cap was changed. A user decision has been requested between a capacity increase and redesigning storage to share current provisioned capacity.

The application currently requires that container: until storage is resolved, authentication returns an unavailable-service response rather than falling back to insecure or process-local sessions. The updated Python login response containing `player.id` and `player.username` must also be deployed before live HTTP login can succeed. No Function deployment has been performed by the agent.

Pending: shared room state, durable idempotency and jobs, rate limits, nginx multi-instance setup, full migration framework, and live end-to-end validation. These are not complete merely because session routes are mounted.

## 18 December: nginx container and Redis adapter

- Added a GAE custom-runtime Dockerfile with nginx and Supervisor. Nginx listens on 8080, proxies WebSocket traffic, limits HTTP requests, and caps request bodies.
- Added optional Socket.IO Redis adapter configuration using `REDIS_URL`; production must provide a private Redis URL for cross-instance fan-out.
- Set Socket.IO to WebSocket transport. Kept GAE at one instance and Supervisor at one Node worker because game state is still in process memory. Increasing either would split game state and corrupt gameplay.
- Added `.dockerignore` so local secrets, migration backups, tests, and dependencies are not copied into the image.
- Cosmos verification confirms 1,000 RU/s at database level and player, prompt, sessions, and rooms containers. Rooms uses `/code` and has no dedicated throughput.
- Full distributed room/game state, room UI/display, durable idempotency, background jobs, session-scoped rate limits, and multi-instance failover remain unfinished. Redis is currently optional and adapter startup is asynchronous; it is not a production readiness signal.
- Tests were not run for these deployment and room changes.

## Additional room recovery API work

- Added Cosmos-backed disconnect reservations and reconnect operations with a five-minute deadline and ETag conflict handling.
- Added authenticated endpoints `POST /rooms/:code/disconnect` and `POST /rooms/:code/reconnect`.
- Added a shared Redis rate-limiter primitive using atomic increment-and-expiry and `429` responses. It is not yet wired to routes or socket events.
- Room APIs are still separate from the current game Socket.IO state machine. Do not deploy this as multi-room gameplay yet.

## Shared-throughput migration preparation

Selected target: `quiplash` with 1,000 RU/s shared database throughput; containers have no dedicated throughput. Implemented `migrations/shared_throughput.py` with export, checksum verification, and restore into a new database. Added `migrations/SHARED_THROUGHPUT.md` with the maintenance-window procedure and recovery limits. Backup files are ignored by Git. Session-container setup now requires an existing database throughput offer.

Four migration tests pass. No live database was exported, deleted, or recreated. Azure CLI is not logged in, so free-tier eligibility remains unverified. The current cap prevents parallel migration; pause all writers, create and independently preserve a verified backup, then obtain explicit approval before deleting the original database for replacement. The migration is prepared, not complete.


## 18 December: shared throughput verified and room endpoints

- Azure read-only inspection confirms database `quiplash` has a 1,000 RU/s shared database offer. `player`, `prompt`, and `sessions` exist; the existing sessions container uses `/id` with TTL enabled.
- Created the `rooms` container with `/code` partitioning and no dedicated throughput. Session container provisioning script now ensures both sessions and rooms containers.
- Added Cosmos-backed room creation with six-character collision-safe codes, point reads by code, and ETag-conditional membership updates. Lobby allocation reserves up to eight players; later arrivals or mid-game joins become audience.
- Added authenticated, origin-checked `POST /rooms` and `POST /rooms/:code/join` endpoints.
- Shared game state is not yet wired into Socket.IO, room-specific displays are not implemented, and this does not yet provide multi-instance gameplay. Five-minute recovery remains process-local. Idempotency receipt helper exists but is not wired to mutations. Nginx/rate limiting/workers remain outstanding.
- Azure Cosmos connectivity check and container listing succeeded. Container provisioning confirmed sessions and rooms are ready.
- Tests were not run during this continuation. Earlier result was 65 Node and 47 Python tests before room endpoint changes.


## Scope 1?4 continuation

Recent change: room-code generation now uses rejection sampling to avoid modulo bias. Room routes retain origin checks and session authentication. Existing persisted room join uses ETag checks and assigns at most eight lobby players. Syntax checks and `git diff --check` passed for the latest changes.

### Completion status for plan sections 1?4

### Historical implementation snapshot (superseded by the current status above)

The following assessment records an earlier implementation stage. The work and open gates have since changed; use the current status and unchecked tasks above for the active sprint state.

These four sections were **not finished at that point**. The following blockers applied to the earlier snapshot:

1. **Authentication:** password hashing, JWT cookies, HTTP auth routes, and session revocation exist. The Python API still lacks service-key enforcement, atomic normalized username uniqueness, and authorized score/prompt operations. Backend async I/O and deployed identity response are not confirmed.
2. **Rooms/recovery:** Cosmos room create/join/disconnect/reconnect operations exist, but `server/main.js` still holds one process-local global game state. Socket.IO game commands and `/display` do not load or broadcast by room; reservation expiry is not run by a durable worker; room UI is absent. Recovery therefore does not restore actual game progress across instances.
3. **Idempotency:** a pending/completed receipt helper exists, but no gameplay, prompt, or score mutation calls it. Pending receipts do not have lease-based recovery. Score persistence can still be repeated after uncertain completion.
4. **Async UI:** existing generic pending UI plus login loading exists, but room create/join, operation-specific status, operation polling, stable-key retries, and durable background job progress are absent.

Do not scale GAE beyond one instance or activate multiple Node workers until room state and all game transitions are persisted and room-scoped. Redis currently handles optional Socket.IO broadcasts only; it does not provide authoritative game state or complete shared rate limiting.

## UI and per-session room limit implementation

- Added a post-login welcome screen with a short description of prompt submission, answering, and voting, plus create-room and join-by-code controls.
- Added a persistent `createdRoomId` reservation to the 24-hour session document. Concurrent attempts cannot both reserve room creation; sessions that have created (or reserved) a room receive `409` for another create, while room join remains available.
- Room creation and join use the existing authenticated, origin-checked HTTP endpoints.
- Remaining blocker: after the HTTP room operation, the current client reconnects to the old global Socket.IO game. The game engine and shared display are still not routed to the selected room. The UI must not be considered end-to-end complete until socket room selection and room-scoped game state are integrated.
- Resolved in the later execution: a pending session reservation keeps its operation identity; room-code allocation is deterministic for that operation; any retry can resume the pending operation even if browser storage lost the original key. Completed reservations still reject a second room. A failure-then-retry integration test covers the room write failure path.


## Socket.IO room selection continuation

- Added `game:room:join`. The server joins the authenticated socket to the persisted room membership and starts a room-scoped game engine. Its public game-state broadcasts are sent only to sockets in that room.
- Connected the welcome screen create/join response to the Socket.IO room join acknowledgement. The game UI opens only after the socket reports success.
- This isolates rooms only within one Node process. The game engine is still constructed in memory and is not loaded from or committed to Cosmos; another instance/restart loses game progress. Shared display sockets are not yet assigned and authorized by room. Do not increase instance count.
- Syntax and diff checks pass. Tests have not yet been run for room socket routing.


## Room state persistence and shared display input

- Room documents now persist a JSON snapshot of the gameplay state; the `usedPrompts` set is serialized as an array and restored as a set when a room engine starts.
- Each room-scoped game engine queues snapshots into Cosmos when it publishes state. Storage failures are reported to server logs.
- `/display` now asks for a room code, joins that room's Socket.IO channel, and receives the saved room display state plus later room-scoped updates.
- Local Node suite: 65 tests passed. JavaScript syntax checks and diff check passed.

### Remaining durability risks

- Game command acknowledgements do not wait for Cosmos persistence. The queued snapshot writer can lose a last update on process shutdown; persistence conflicts are logged but not retried. These room transitions are not yet strongly durable or idempotent.
- There is no distributed room lock/version coordinator. Two instances can load the same snapshot and race; Cosmos ETags prevent silent overwrite, but the losing in-memory engine is not reconciled. Keep GAE at one instance and one worker.
- Reconnect reservations and expiry are still maintained by process-local timers, not a durable worker. Room membership and full game snapshot are stored separately.
- Session score award idempotency, HTTP/Python API authorization completion, durable background jobs, shared Redis rate limiting, and complete multi-instance failure/recovery acceptance remain outstanding.


## Acknowledge only after room snapshot persistence

- Room-scoped game-state publications now return their Cosmos write promise. Login, prompt, start, answer, vote, advance, end, and quit acknowledgements wait for the corresponding snapshot write. A write failure returns an error to the client; broadcasts may already have been emitted, so clients should refresh state after a failed acknowledgement.
- Cosmos ETag conflicts do not overwrite the newer document. The room engine reloads the latest snapshot and rejects that command with `409`; the next command starts from the refreshed state. The failed command is not automatically replayed because a replay may no longer be valid in the newer phase.
- Recommended conflict strategy: retain optimistic ETags, retry only bounded infrastructure retries where the ETag remains current; on `412`, reload and revalidate, return `409` if the operation is stale. Never blind-replace a document. Add durable idempotency receipts in the same room partition before enabling automatic command replay.
- Node suite: 65 tests passed after acknowledgement ordering changes; diff check passed.

Remaining: acknowledgements for prompt submission can still follow an external Python API write before the room snapshot, so prompt creation needs a shared idempotency key/outbox. Snapshots currently store the complete game state in a Cosmos document; enforce a document-size budget and split/archive if it approaches Cosmos item limits. Multiple writers can still diverge in memory after a conflict; GAE remains one instance until a per-room command coordinator or transactional state transition is added. Final score writes still need durable idempotency.


## Optimistic concurrency and reconnect continuation

- Room snapshot loading now returns both the persisted game state and its Cosmos `_etag`. Saves carry the ETag captured at load/save-queue time and use Cosmos `ifMatch`; a stale ETag returns `409` without replacing newer room state.
- Concurrent joins retry bounded ETag conflicts and re-evaluate capacity against the latest document. A focused concurrent test verifies eight player seats and audience assignment for the ninth join.
- After a conflict, that game engine reloads the latest snapshot and rejects the conflicting command. No automatic command replay occurs. The next user action is validated against the reloaded state.
- The room emits the refreshed authoritative state before the `409` acknowledgement, so the browser can render the latest phase and prompt before the user retries.
- Room-state broadcasts now happen after the snapshot write succeeds, so Socket.IO acknowledgements and normal state broadcasts follow durable persistence.
- The browser stores only its selected room code in `sessionStorage` and rejoins that room after socket reconnect. Reconnect rejects a participant whose persisted five-minute deadline has expired.
- A room engine restored from Cosmos schedules its saved reconnect deadlines, including already-expired deadlines, so a process restart does not silently extend a seat reservation.
- Focused tests cover successful ETag progression, stale-write rejection, conflict refresh, and simultaneous seat allocation. `npm.cmd test`: 69 passed.

These changes improve single-room conflict detection and recovery. They do **not** make active socket ownership atomic across multiple instances. Keep deployment at one GAE instance/Node worker until connection fencing and durable cleanup are implemented and multi-instance acceptance tests pass.


## Idempotency continuation

- Room Socket.IO commands now require a 16–128 character idempotency key. Commands are serialized within a room engine; actor, event, key, canonical request fingerprint, and result are stored in the same Cosmos room snapshot as the effect. Identical retries replay the stored result; changed input returns `409`; missing keys return `400`.
- Room creation reserves one create operation in the session document and derives a repeatable room code from that operation. Repeating the request after a lost response returns the same room. Room joins store an ETag-protected receipt with the member update.
- Registration requires a key and uses a deterministic ID derived from the case-folded username. A same-key retry verifies the existing password hash and returns success; a key reused with a different password returns `409`. This prevents new case-insensitive duplicate registrations in the current `/id` partition. Existing-account duplicate detection and migration to a normalized-username partition are still required.
- Login session creation requires a key and uses a deterministic session ID, so a retry returns the original unrevoked session. Refresh/logout and HTTP disconnect/reconnect require keys; room membership receipts are saved with the ETag-protected room document. Socket connect claims are idempotent room commands and lease changes are persisted; disconnect callbacks still lack their own durable operation receipts.
- Python Function routes now explicitly use Function authorization. Prompt creation uses a deterministic prompt ID and request fingerprint; final scores use conditional player-document replacement with permanent per-game award fingerprints. Final-score effects are recorded as a pending room operation before external writes, then the result receipt is committed after all score writes succeed. A restored room resumes pending score work.
- The UI retains operation keys in `sessionStorage` across timeouts and sends them for registration, login, room create/join, and gameplay commands. A user with a valid cookie can reach the welcome screen before selecting a room.
- Node suite: 90 tests passed. Python suite: 56 tests passed. Changed JavaScript syntax checks and `git diff --check` pass.
- HTTP refresh/logout now reject requests without a valid idempotency key; the browser retains refresh/logout keys across uncertain outcomes. HTTP recovery receipts store the original reconnect deadline so a repeated disconnect does not extend the five-minute window.
- Room creation retry now compares the room host against stable player identity, avoiding a second deterministic room when the session ID and player ID differ.
- Each Socket.IO room command reads the latest Cosmos snapshot before phase/permission validation. Its subsequent ETag write remains the commit guard; a stale write reloads and broadcasts the newest snapshot, returns `409`, and never replays the failed command.
- Room disconnect and reservation-expiry transitions now share the per-room command queue, so local timers cannot race a queued gameplay mutation. Expiry still uses process timers and is not a distributed cleanup worker.
- Added Redis atomic increment/expiry counters with hashed keys: failed-login account buckets, per-IP login attempts, per-session room-code joins, and per-session Socket.IO packets. Node HTTP and Socket.IO responses include retry timing. Production now requires `REDIS_URL`; startup waits for Redis and the Socket.IO adapter before listening. Added `/healthz` for health checks through nginx.
- `REDIS_URL` is not configured in this workspace and no managed Redis instance was provisioned. Shared limits and cross-instance broadcasts are therefore implemented but not live-verified; do not deploy until the private runtime connection is supplied.
- Room login stores the active Socket.IO ID as a connection lease in the ETag-protected game snapshot. Each command refreshes that snapshot before checking the lease; a replaced socket receives `409` and cannot mutate the room. A two-engine test verifies this fence. The old socket can remain connected until its transport closes, but it has no command authority.
- Room snapshot commits now synchronize membership and phase into the room document, so late joins see the live phase and take audience seats. A once-per-minute Cosmos sweep expires persisted reconnect reservations, transfers host control, and applies a 24-hour TTL to closed rooms. Newly joined seats receive a five-minute provisional reservation until the socket lease is durably claimed.
- Room disconnect callbacks now reload the latest ETag, revalidate the socket lease, and save a deterministic operation receipt; a stale worker cannot mark a newer socket disconnected. Reservation expiry records its deterministic operation receipt in the same room-document update.

Remaining risks: receipt maps and embedded score-award ledgers grow for the life of their documents; add size limits/archival before scale. Python endpoints are protected by the Azure Function key, but prompt ownership and score authority are not independently bound to a signed service identity. Multiple instances may hold transport connections for the same account; persisted leases fence stale mutations, but distributed cleanup and full cross-instance game acceptance remain unverified. Keep GAE at one instance and one Node worker.
