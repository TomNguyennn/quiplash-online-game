# Quiplash by Tom

Run `npm install` and `npm start`, then open `http://localhost:8080`. Set `BACKEND` to your Azure Function App HTTPS URL and `AZURE_FUNCTION_API_KEY` to its Function key in `.env`. Configure `AI_URL` and `AI_KEY` in `.env` for Azure OpenAI prompt generation. The model is fixed in code to `gpt-5.4-nano` and the API version to `2024-12-01-preview`; environment variables cannot override them. Set `PORT` to change the game server port.

All participants log in through Socket.IO. The server assigns up to eight players and then audience. Players must each submit a prompt before the admin can start. The admin advances answers, voting, results, and scores through three rounds. The server broadcasts `game:state` and sends private assignments in `game:private`. Disconnects retain membership for 30 seconds to allow the same account to reconnect. Game state is in memory, so run one server instance.

Run `node --test test/auth-lobby.test.js` for the auth and lobby checks.

## Google App Engine deployment

The existing project is `comp3207-quiplash-516020`, in `europe-west2`. Do not create another project or App Engine application. Google builds the container; no Dockerfile is needed. Use Node 26 locally.

Run `npm ci` and `npm test`. On PowerShell systems that block npm.ps1, use `npm.cmd`.

The current configuration is for local testing. `.env` is excluded from deployment. Before deploying again, configure a publicly reachable `BACKEND` and securely supply `AI_KEY` in the runtime environment; `AI_URL` remains in `app.yaml`. Do not commit the AI key. Startup Secret Manager loading has been removed. A deployed service cannot reach the tester on your computer through `localhost:8181`.

Deploy with `npm run gdeploy -- --version=v1`. Use a new version name for subsequent releases. If gcloud is not on PATH, use PowerShell:

```powershell
& 'C:\Program Files (x86)\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd' app deploy app.yaml --project=comp3207-quiplash-516020 --version=v1
```

Open https://comp3207-quiplash-516020.nw.r.appspot.com. Verify static assets, a WebSocket HTTP 101 upgrade, and a complete three-player game including Azure AI generation and persisted scores. Test disconnect and login within 30 seconds. Inspect Cloud Logging for startup or Azure errors, without logging keys.

Keep one instance and route all traffic to one version. Deploy between games: restarts reset in-memory state, and rollback restores code rather than games. Stop superseded versions to avoid extra charges. Flexible does not scale to zero; configure billing alerts. WebSockets expire after one hour, requiring reconnection and login. Session affinity supports polling but does not share game state between instances.

Run `node scripts/check-deployment.cjs` to verify the public pages and secure Socket.IO handshake after deployment. This check does not create players or modify game state.

Prompt selection is performed at the start of every round. The target is half past API prompts and half new prompts (current player/audience submissions plus fresh AI). Odd totals alternate the extra slot across rounds. One unique AI prompt is required in the first round. Current-game submissions returned by the API count only as new, and assigned text cannot repeat. If past prompts are unavailable, new prompts fill those slots and the host sees a notice. If more new prompts are needed, the host can wait for submissions or explicitly request AI generation. API failures and failed round preparation leave the round unchanged. Late submissions become eligible for the next round.

### Local configuration

```env
BACKEND=https://YOUR-FUNCTION-APP.azurewebsites.net
AZURE_FUNCTION_API_KEY=your-function-key
AI_URL=https://YOUR-RESOURCE.openai.azure.com/
AI_KEY=your-ai-key
```

Run `npm start` (or `npm.cmd start` in PowerShell). Restart after editing `.env`. Remote backend requests require HTTPS and send `AZURE_FUNCTION_API_KEY` in the `x-functions-key` header, never in the URL. This Function App uses an empty route prefix; do not append `/api`. For local tester use, set `BACKEND=http://localhost:8181`; loopback requests receive no Function key. Supply `BACKEND` and the Function key separately in the deployed runtime; `.env` is not deployed and keys must not be committed.
# Shared display

Open `/display` on a projector or shared screen. It needs no login and does not occupy a player slot. Players use `/` on their own devices.

Optionally set `JOIN_URL=https://your-app.appspot.com/` in the environment to control the joining address shown on the display. Without it, the display uses its current website origin. For phones on your local network, open the site using the server computer's reachable network address or configure that address as `JOIN_URL`; `localhost` only refers to the device viewing it. Room codes are not required.


When all players and audience members disconnect, the game resets to an empty lobby after every 30-second reconnect window expires. Display connections do not prevent reset. A pending game transition finishes before reset; an abandoned game does not trigger final-score saving.

Use Quit game to leave immediately without a reconnect reservation. Earned scores remain during an active game; lobby membership and scores are removed. Join again reconnects to the login screen. Accidental disconnects retain the 30-second grace period.

## Persistent authentication configuration

The Node server now requires `DATABASE_NAME`, `AZURE_COSMOS_DB_CONNECTION_STRING`, `SESSION_JWT_SECRET` (at least 32 bytes), and `APP_ORIGIN` (the exact browser origin, such as `http://localhost:8080`). Use HTTPS outside loopback development. Keep the same signing secret across instances and supply it securely in deployment.

Provision the sessions container using `node scripts/create-session-container.cjs quiplash` before using HTTP login. The container uses `/id` partitioning and TTL. Azure currently rejects this creation because of the account throughput cap; see `SPRINT_PLAN.md`. Login requires the updated Python Function response with a stable player identity. The new login flow fails closed until these prerequisites are met.

The browser uses `/auth/login`, `/auth/register`, `/auth/session`, `/auth/refresh`, and `/auth/logout`. JWTs remain in HttpOnly cookies. Game reservations last five minutes; game state is still in memory, so continue running only one game instance until the shared-room implementation is complete.
