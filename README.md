# Quiplash by Tom

Run `npm install` and `npm start`, then open `http://localhost:8080`. Set `AZURE_FUNCTIONS_ENDPOINT` to your Azure Function App HTTPS URL and `AZURE_FUNCTION_API_KEY` to its Function key in `.env`. Configure `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_MODEL` (the Azure deployment name), and `AZURE_OPENAI_API_VERSION` for prompt generation through the Azure OpenAI SDK. Set `PORT` to change the game server port.

Participants register and log in through same-origin HTTP endpoints. An `HttpOnly` session cookie authenticates Socket.IO and room APIs. After login, a user can create one room per session or join by its six-character code. A room assigns up to eight players; later arrivals become audience. Cosmos stores each room snapshot and uses ETags to reject stale writes. Disconnect recovery lasts five minutes. The server acknowledges game commands only after the room snapshot is saved.

Run `node --test test/auth-lobby.test.js` for the auth and lobby checks.

## Google App Engine deployment

The existing project is `comp3207-quiplash-516020`, in `europe-west2`. Do not create another project or App Engine application. The GAE Flexible custom runtime uses the repository Dockerfile, nginx on port 8080, and two Node workers on internal ports 8081 and 8082. Use Node 26 locally.

Run `npm ci` and `npm test`. The test command preloads `scripts/node-test-env.cjs`, which supplies non-production fixtures so host `.env` values and Redis are not needed. On PowerShell systems that block npm.ps1, use `npm.cmd`.

The Python Function dependencies are locked in `Quiplashnn1c23/requirements.lock` with hashes for Python 3.14. The local version is declared in `Quiplashnn1c23/.python-version`. Sync the lock and run the suite with:

```sh
uv pip sync Quiplashnn1c23/requirements.lock --python .venv/bin/python --require-hashes
.venv/bin/python -m unittest discover -s Quiplashnn1c23/tests
```

On Windows, replace `.venv/bin/python` with `.venv\Scripts\python.exe`.

Configure the Azure Function App language stack as Python 3.14 on a supported hosting plan. The repository cannot verify the runtime currently selected in Azure; confirm it in the Function App configuration before deployment. See [Azure Functions runtime versions](https://learn.microsoft.com/en-us/azure/azure-functions/functions-versions).

The current configuration is for local testing. `.env` is excluded from deployment. Before deploying, supply every value checked by `npm run deploy:preflight` to the GAE runtime, and configure the same `SERVICE_IDENTITY_SECRET` in the Azure Function App settings. Keep credentials out of Git. Production startup fails if `REDIS_URL` is missing because shared rate limits and Socket.IO broadcasts depend on it. A deployed service cannot reach the tester on your computer through `localhost:8181`.

For GAE Flexible, Google Cloud Memorystore for Redis can provide the shared Redis service. Create it in the app's region on an authorized VPC, set `network.name` in `app.yaml` to that VPC, and set `REDIS_URL=redis://<PRIVATE_IP>:<PORT>` from the instance connection details. GAE Flexible can reach Memorystore on that network without a Serverless VPC Access connector. Confirm connectivity from both Node workers before deployment acceptance. The private IP and port are deployment settings, not Redis credentials.

For this project, select `comp3207-quiplash-516020` and `europe-west2`. Check the current App Engine network (the default is `default` when `network.name` is omitted), then create a Basic instance for development or Standard for availability:

```sh
gcloud config set project comp3207-quiplash-516020
gcloud redis instances create quiplash-redis --region=europe-west2 --size=1 --network=default --tier=basic
gcloud redis instances describe quiplash-redis --region=europe-west2
```

Use the returned `host` and `port` as `REDIS_URL=redis://HOST:PORT`. For authenticated or TLS Redis, enable the corresponding Memorystore feature and configure the URL/client options to match; this app currently creates a standard Redis client from `REDIS_URL` and has no separate TLS/auth setting. Redis is private, so deploy GAE on the same authorized VPC. Memorystore defaults to Basic if `--tier` is omitted; Basic has no replica failover.

Create one Secret Manager secret per sensitive value (for example `SESSION_JWT_SECRET`, `SERVICE_IDENTITY_SECRET`, `AZURE_FUNCTION_API_KEY`, `AZURE_OPENAI_API_KEY`, `AZURE_COSMOS_DB_CONNECTION_STRING`, and `REDIS_URL`). Enable Secret Manager API, create each value without putting it in shell history, then grant the App Engine runtime service account access only to those secrets:

```sh
gcloud services enable secretmanager.googleapis.com
printf %s "$SECRET_VALUE" | gcloud secrets create SECRET_ID --data-file=-
gcloud secrets add-iam-policy-binding SECRET_ID \
  --member="serviceAccount:GAE_RUNTIME_SERVICE_ACCOUNT" \
  --role="roles/secretmanager.secretAccessor"
```

Repeat `gcloud secrets create` for each secret ID, or add a new version with `gcloud secrets versions add SECRET_ID --data-file=-`. The service account is the version's runtime identity, not necessarily the account running `gcloud app deploy`. Set `SECRET_MANAGER_BINDINGS` to a JSON object mapping environment variable names to secret resource names, for example `{"SESSION_JWT_SECRET":"projects/PROJECT_ID/secrets/session-jwt","REDIS_URL":"projects/PROJECT_ID/secrets/redis-url"}`. Startup reads each `latest` version into the named environment variable before launching either Node worker. `npm start` uses the same loader; with no bindings, local `.env` values are used as usual. Store nonsecret settings (`DATABASE_NAME`, `APP_ORIGIN`, `AZURE_FUNCTIONS_ENDPOINT`, `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_MODEL`, and `AZURE_OPENAI_API_VERSION`) as deployment environment variables.

Store signing keys, Azure keys, the Cosmos connection string, and the Redis URL in Google Secret Manager. Give the GAE runtime service account `roles/secretmanager.secretAccessor` on only the required secrets. Do not put secret values in `app.yaml` or the image.

The startup loader in `scripts/start.js` uses Application Default Credentials from the GAE runtime service account to read the configured `latest` versions into process memory before launching either Node worker. Grant access per secret and never log secret values. The Cloud CLI deployment identity and runtime service account are different principals: deploying a version does not grant that version access to secrets.

`npm run gdeploy` runs `npm run deploy:preflight` before `gcloud app deploy`. The preflight checks required runtime variable names, URL schemes, and minimum secret lengths without printing secret values. It cannot verify Azure-side secret parity, Cosmos access, Redis connectivity, or the GAE image; those require the deployment environment.

Deploy with `npm run gdeploy -- --version=v1`. Use a new version name for subsequent releases. If gcloud is not on PATH, use PowerShell:

```powershell
& 'C:\Program Files (x86)\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd' app deploy app.yaml --project=comp3207-quiplash-516020 --version=v1
```

Open https://comp3207-quiplash-516020.nw.r.appspot.com. Verify static assets, a WebSocket HTTP 101 upgrade, and a complete three-player game including Azure AI generation and persisted scores. Test disconnect and login within five minutes. Inspect Cloud Logging for startup or Azure errors, without logging keys.

Keep one GAE instance until managed Redis, live cross-instance socket fencing, cleanup, and multi-instance game acceptance are complete. The image runs two Node workers on that instance behind nginx. Cosmos ETags and persisted leases reject stale mutations, but live multi-instance recovery has not been accepted yet. Deploy between games and use `/healthz` for container health checks. Flexible does not scale to zero; configure billing alerts. WebSockets expire after one hour, requiring reconnection.

Run `node scripts/check-deployment.cjs` to verify the public pages and secure Socket.IO handshake after deployment. This check does not create players or modify game state.

Prompt selection is performed at the start of every round. The target is half past API prompts and half new prompts (current player/audience submissions plus fresh AI). Odd totals alternate the extra slot across rounds. One unique AI prompt is required in the first round. Current-game submissions returned by the API count only as new, and assigned text cannot repeat. If past prompts are unavailable, new prompts fill those slots and the host sees a notice. If more new prompts are needed, the host can wait for submissions or explicitly request AI generation. API failures and failed round preparation leave the round unchanged. Late submissions become eligible for the next round.

Prompt creation stores a keyed pending operation in the prompt partition before translation. `POST prompt/status` reports its durable state and uses the original `Idempotency-Key` plus the same signed service identity. The Node caller polls while translation is active. Expired operation leases can be reclaimed; only the current lease owner can replace the operation marker with the completed prompt. Prompt queries exclude operation markers.

Prompt moderation also requires an idempotency key. It stores a fingerprinted operation in the prompt partition, renews an ETag-conditional lease while calling Content Safety, and caches the completed result. `POST prompt/moderate/status` reports progress and resumes work after a lease expires.

Prompt deletion is an admin-only response to a player request or a reported prompt; ordinary prompt creation does not invoke moderation. Set a separate `PROMPT_ADMIN_SECRET` of at least 32 bytes in the Function App settings and keep it out of Node and the browser. An admin calls `POST prompt/delete/preview` with a username and the Function key plus `X-Quiplash-Admin-Secret`, reviews the returned prompt IDs, then calls `POST prompt/delete` with that username, `prompt-ids` (up to 100 IDs per request), and a stable `Idempotency-Key`. Retries use the same IDs and key, so they cannot remove prompts created after the preview. Keep the reviewed ID list until the deletion has completed.

### Local configuration

```env
AZURE_FUNCTIONS_ENDPOINT=https://YOUR-FUNCTION-APP.azurewebsites.net
AZURE_FUNCTION_API_KEY=your-function-key
SERVICE_IDENTITY_SECRET=at-least-32-random-bytes-shared-with-function-app
AZURE_COSMOS_DB_CONNECTION_STRING=your-cosmos-connection-string
DATABASE_NAME=quiplash
SESSION_JWT_SECRET=at-least-32-random-bytes
APP_ORIGIN=http://localhost:8080
REDIS_URL=redis://localhost:6379
AZURE_OPENAI_ENDPOINT=https://YOUR-RESOURCE.openai.azure.com/
AZURE_OPENAI_API_KEY=your-ai-key
AZURE_OPENAI_MODEL=your-deployment-name
AZURE_OPENAI_API_VERSION=your-supported-api-version
```

Run `npm start` (or `npm.cmd start` in PowerShell). Restart after editing `.env`. Remote backend requests require HTTPS and send `AZURE_FUNCTION_API_KEY` in the `x-functions-key` header, never in the URL. Prompt creation and score awards also require a timestamped HMAC signature over the route, request body, username, and idempotency key. Set the same `SERVICE_IDENTITY_SECRET` in Node and the Azure Function App; never send it to the browser. This Function App uses an empty route prefix; do not append `/api`. For local tester use, set `AZURE_FUNCTIONS_ENDPOINT=http://localhost:8181`; loopback requests receive no Function key. Supply runtime values securely; `.env` is not deployed and keys must not be committed.
# Shared display

Open `/display` on a projector or shared screen, then enter the room code to follow that room. The display needs no login and does not occupy a player slot. Players use `/` on their own devices.

Optionally set `JOIN_URL=https://your-app.appspot.com/` in the environment to control the joining address shown on the display. Without it, the display uses its current website origin. For phones on your local network, open the site using the server computer's reachable network address or configure that address as `JOIN_URL`; `localhost` only refers to the device viewing it.


When all players and audience members disconnect, the game resets to an empty lobby after every five-minute reconnect window expires. Display connections do not prevent reset. A pending game transition finishes before reset; an abandoned game does not trigger final-score saving.

Use Quit game to leave immediately without a reconnect reservation. Earned scores remain during an active game; lobby membership and scores are removed. Join again reconnects to the login screen. Accidental disconnects retain the five-minute grace period.

## Persistent authentication configuration

The Node server requires `DATABASE_NAME`, `AZURE_COSMOS_DB_CONNECTION_STRING`, `SESSION_JWT_SECRET` (at least 32 bytes), and `APP_ORIGIN` (the exact browser origin, such as `http://localhost:8080`). Protected Python mutations also require `SERVICE_IDENTITY_SECRET` (at least 32 bytes) in Node and the Function App. Use HTTPS outside loopback development. Keep the same signing secrets across instances and supply them securely in deployment.

Before listening, the Node server performs read-only Cosmos checks for the database, `sessions` container, and configured room container. Startup fails if any required persistence resource is unavailable; `/healthz` is served only after the dependency checks pass.

Provision the `sessions` container using `node scripts/create-session-container.cjs quiplash` before using HTTP login if it is missing. The container uses `/id` partitioning and TTL. Login requires the Python Function response with a stable player identity. The login flow fails closed when required storage or secrets are unavailable.

The browser uses `/auth/login`, `/auth/register`, `/auth/session`, `/auth/refresh`, and `/auth/logout`. JWTs remain in HttpOnly cookies. Room snapshots, command receipts, and five-minute reconnect reservations are stored in Cosmos. Keep GAE at one instance until managed Redis and live multi-instance acceptance are complete.

Run `.venv\Scripts\python.exe scripts\check-async-cosmos.py` to check the Python Function's async Cosmos client. It reports only connection success and the aggregate player count.

## Normalized player partition migration

`migrations/normalized_usernames.py` copies player documents into a separate `player_normalized` container partitioned by `/normalized_username`. It detects case-insensitive duplicate usernames before writing, preserves the source container, fingerprints the source, and resumes from an ignored checkpoint file after interruption. The migration requires an explicit environment/database selection. By default, it reads the matching environment-suffixed Cosmos setting. If the intended account is stored in the base `AZURE_COSMOS_DB_CONNECTION_STRING` variable, pass that exact variable explicitly:

```powershell
.venv\Scripts\python.exe migrations\normalized_usernames.py status --environment development --database quiplash --connection-variable AZURE_COSMOS_DB_CONNECTION_STRING
.venv\Scripts\python.exe migrations\normalized_usernames.py plan --environment development --database quiplash --connection-variable AZURE_COSMOS_DB_CONNECTION_STRING
.venv\Scripts\python.exe migrations\normalized_usernames.py apply --environment development --database quiplash --connection-variable AZURE_COSMOS_DB_CONNECTION_STRING --backup-verified
```

Before `apply`, pause account and score writes, verify a restorable backup, and review the duplicate report. Apply requires `--backup-verified` and takes an ETag-protected, five-minute Cosmos lease recorded in `migration_state`. The lease is renewed during copying; concurrent applies are rejected. Each migration version pins its script SHA-256, while the local checkpoint pins the source snapshot SHA-256. Resume only with unchanged source and migration version. Check `status` for `not_started`, `running`, `interrupted`, or `complete`. Verify the target before changing the Function App settings to `PlayerContainerName=player_normalized` and `PlayerPartitionKeyPath=/normalized_username`. Keep the original container intact. After switching writes to the target, rollback requires a reverse migration or another controlled cutover; the source will no longer contain new writes.

## Room partition migration

`migrations/room_partition.py` prepares a copy from the current `/code` partition to `rooms_by_id`, partitioned by `/roomId`. It assigns each room a deterministic immutable internal ID derived from its random six-character code, so duplicate code allocation conflicts within one partition after cutover. It verifies room snapshots and creates the target with TTL enabled so closed-room expiry remains active. Use the same explicit environment-specific connection variable and backup steps as the player migration:

```powershell
.venv\Scripts\python.exe migrations\room_partition.py plan --environment development --database quiplash --connection-variable AZURE_COSMOS_DB_CONNECTION_STRING
.venv\Scripts\python.exe migrations\room_partition.py status --environment development --database quiplash --connection-variable AZURE_COSMOS_DB_CONNECTION_STRING
.venv\Scripts\python.exe migrations\room_partition.py apply --environment development --database quiplash --connection-variable AZURE_COSMOS_DB_CONNECTION_STRING --backup-verified
```

Pause room writes before `apply`. Once the copy is verified, switch the Node runtime settings to `RoomsContainerName=rooms_by_id` and `RoomPartitionKeyPath=/roomId`. Keep the original container unchanged until acceptance is complete. Do not enable multiple GAE instances until managed Redis and live cross-instance game recovery have passed.

After the player partition cutover, each final-score award is saved as a permanent item in the player's normalized-username partition in the same transaction as the player's running totals. Existing `score_awards` entries remain as legacy replay records. Rooms stop accepting new games after 24 hours or when their snapshot reaches the new-game size budget. A game already underway may finish; an inactive game closes after 30 minutes. Closed rooms retain receipts for 24 hours through TTL. Historical per-game scores remain in the award items, while older records that stored only a fingerprint cannot supply a past per-game score.
