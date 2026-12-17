# Multiplayer security and scaling sprint

Last reviewed: 17 December 2026.

## Current status

The sprint is partially implemented. Password hashing is wired into the Python API, and an initial password migration script exists. Shared rooms, JWT sessions, reliable retries, multi-instance deployment, and the new UI are not implemented. No deployment or database migration has been performed.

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
- Current reconnect behavior still requires login within 30 seconds.

### Validation completed

| Check | Result |
| --- | --- |
| `npm.cmd test` | 54 tests passed |
| Python `test_passwords.py` | 4 tests passed |
| Full Python test discovery | Blocked: seven test modules could not import missing Azure dependencies |
| `git diff --check` | Passed after the password changes |
| Live Cosmos migration | Not run |
| Multi-instance/browser acceptance tests | Not run |

The default Windows `python` launcher failed. The focused tests ran with `C:/Users/tomqu/AppData/Local/Python/pythoncore-3.15-64/python.exe`. A subsequent dependency download failed under network restrictions; the elevated retry was interrupted. The proposed Node dependencies are not installed or recorded in `package.json`.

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

- [ ] Separate registration input from stored account models.
- [ ] Enforce normalized username uniqueness atomically. Migrate to a container partitioned by normalized username while retaining stable player IDs and scores; detect duplicate usernames before cutover.
- [ ] Allow new passwords of 8–128 characters without truncation. The current validator and browser input still enforce the old maximum.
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

The current login implementation rejects legacy plaintext-only accounts. Run and verify the credential migration during a coordinated maintenance window before deploying the changed login code. The migration has not yet been integration-tested. Do not describe the current branch as production-ready or the sprint as complete.
