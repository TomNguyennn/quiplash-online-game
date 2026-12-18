# Multiplayer security and scaling sprint

Last reviewed: 18 December 2026.

## Current status

The sprint is partially implemented. Password hashing is wired into the Python API, and an initial password migration script exists. JWT session services and HTTP routes are wired into the application and browser. Live login is blocked until the sessions container is provisioned and the updated Python identity response is deployed. Shared rooms, reliable retries, multi-instance deployment, and the new UI remain unfinished. The user reports the password migration completed. No deployment has been performed by the agent.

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
- Current gameplay uses one in-memory game on one GAE instance.
- Reconnect reservations now last five minutes; browser recovery uses the session cookie.

### Validation completed

| Check | Result |
| --- | --- |
| `npm.cmd test` | 65 tests passed |
| Python `test_passwords.py` | 4 tests passed |
| Full Python test discovery | 43 tests passed using `.venv/Scripts/python.exe` |
| `git diff --check` | Passed after the password changes |
| Live Cosmos migration | Completed by user; not independently verified |
| Multi-instance/browser acceptance tests | Not run |

Validation now uses the existing `.venv/Scripts/python.exe`. Node dependencies were installed successfully after an elevated network retry; npm reported zero vulnerabilities.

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
- [ ] Enforce normalized username uniqueness atomically. Migrate to a container partitioned by normalized username while retaining stable player IDs and scores; detect duplicate usernames before cutover.
- [x] Allow passwords of 8 to 128 characters without truncation in registration and the browser.
- [ ] Keep login errors generic and address account-enumeration timing differences.
- [ ] Require a server credential for the Python API; authorize prompt ownership from verified identity and restrict score updates to the game service.
- [ ] Move browser registration, login, recovery, refresh, and logout to same-origin HTTP endpoints.
- [ ] Issue JWTs using an established library and a fixed algorithm allowlist, with player ID, session ID, issuer, audience, and expiry.
- [ ] Store JWTs in `HttpOnly`, `Secure`, `SameSite=Lax` cookies in production; never put credentials or tokens in local storage.
- [ ] Use 15-minute JWTs, server-validated refresh, and a 24-hour absolute session lifetime.
- [ ] Persist session validity; revoke sessions on logout and check current permissions on every mutation.
- [ ] Validate HTTP and WebSocket origins and protect cookie-authenticated HTTP mutations against CSRF.

### 2. Shared rooms and five-minute recovery

- [ ] Replace global game state with room-scoped services and a Cosmos room store.
- [ ] Allocate codes atomically with collision retries and immutable internal room IDs.
- [ ] Partition room state, memberships, command receipts, and pending work by room ID. Use optimistic concurrency and transactional batches for related writes.
- [ ] Scope broadcasts, private assignments, host actions, and shared display connections to their room.
- [ ] Allocate the eight seats atomically, counting disconnected reservations. New arrivals during a game become audience; do not automatically promote existing audience members.
- [ ] Persist reconnect deadlines and connection leases so worker crashes also start recovery. Use periodic cleanup instead of process-local timers.
- [ ] Restore assignments, scores, and outstanding operation status on any instance before the reservation expires; expire at five minutes.
- [ ] Fence replaced connections so stale sockets cannot submit commands. Keep one active connection per account per room.
- [ ] Transfer host control after reservation expiry or immediately on Quit. Close abandoned rooms after all participant reservations expire.

### 3. Idempotency and durable work

- [ ] Require `Idempotency-Key` for HTTP mutations and `idempotencyKey` for Socket.IO commands.
- [ ] Cover registration, session mutations, room creation/joining, prompts, answers, votes, host transitions, quitting, and score persistence.
- [ ] Scope receipts to actor, operation, and room where applicable. Store a safe request fingerprint, status, and result without storing credentials.
- [ ] Return the existing result for an identical retry, `409` for changed input under the same key, and `400` for a missing key.
- [ ] Atomically commit local effects and receipts. Use durable pending-work records for cross-partition or external operations.
- [ ] Pass stable downstream keys for prompts and scores. A crash or lost acknowledgement must not duplicate a prompt or increment scores twice.
- [ ] Retain receipts throughout an active room and for 24 hours after closure; retain score-award deduplication permanently.
- [ ] Return operation IDs for slow translation, moderation, AI generation, and score persistence. Workers claim jobs with leases and publish outcomes.
- [ ] Revalidate room version and phase before committing delayed results; fence expired workers.

### 4. Async backend and loading UI

- [ ] Use asynchronous Cosmos/HTTP clients in Python and bounded offloading for password hashing.
- [ ] Acknowledge ordinary commands after durable commit.
- [ ] Add room creation/joining and room-specific display UI.
- [ ] Replace the global loading flag with operation-specific states for login, joining, recovery, submissions, round preparation, and score saving.
- [ ] Disable conflicting actions only; preserve drafts on failure and expose accessible progress and retry messages.
- [ ] Treat timeouts as unknown outcomes: query operation status or retry with the same key. Deliberate new actions use new keys.

### 5. nginx, GAE, Redis, and rate limiting

- [ ] Add a GAE Flexible custom container with nginx on port 8080 and two internal Node workers.
- [ ] Configure WebSocket upgrades, health checks, timeouts, process supervision, and graceful shutdown.
- [ ] Use WebSocket-only Socket.IO transport and the Redis adapter for cross-instance broadcasts.
- [ ] Configure private managed Redis access and shared rate-limit counters.
- [ ] Start with configurable limits: five failed logins/account/15 minutes, 30 login attempts/IP/15 minutes, ten room-code attempts/session/minute, and 60 game commands/session/minute.
- [ ] Add nginx HTTP/body-size limits and enforce shared limits in Node, including established WebSocket messages.
- [ ] Return `429` with retry timing and trust forwarding headers only from the configured proxy chain.
- [ ] Record failures, throttling, operation latency, retries, recovery outcomes, and database conflicts without credentials or tokens.

### 6. Migration framework and rollout

- [ ] Extend the initial script into versioned `status`, `plan`, and `apply` tooling with checksums, a migration lock, explicit environment selection, and resumable checkpoints.
- [ ] Add shared room/session storage and normalized-account migration.
- [ ] Validate migration reruns, conflict handling, interruption recovery, and removal of plaintext fields.
- [ ] Require a verified backup before production migration; document forward recovery without recreating plaintext passwords.
- [ ] Deploy between games after integration validation. Do not enable multiple instances while state remains process-local.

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

The user reports the password migration completed. Existing login requires hashed credentials; never roll back to plaintext storage. Live migration correctness has not been independently verified by the agent. The sprint remains incomplete and is not production-ready.

## Latest implementation update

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

These four sections are **not finished**. The following blockers mean this code must not be presented as the completed sprint:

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
- Durable session reservation can remain `pending` if room creation fails; add a recoverable idempotent creation operation before production use.
