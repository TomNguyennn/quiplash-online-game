# Quiplash by Tom

Run `npm install` and `npm start`, then open `http://localhost:8080`. Set `BACKEND=http://localhost:8181` in `.env` for a separately running local Part 1 API backend. Configure `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, and `AZURE_OPENAI_MODEL` (the deployment name) for prompt generation in the Node server; `AZURE_OPENAI_API_VERSION` must be set to the API version supported by your deployment. Set `PORT` to change the game server port.

All participants log in through Socket.IO. The server assigns up to eight players and then audience. Players must each submit a prompt before the admin can start. The admin advances answers, voting, results, and scores through three rounds. The server broadcasts `game:state` and sends private assignments in `game:private`. Disconnects retain membership for 30 seconds to allow the same account to reconnect. Game state is in memory, so run one server instance.

Run `node --test test/auth-lobby.test.js` for the auth and lobby checks.

## Google App Engine deployment

The existing project is `comp3207-quiplash-516020`, in `europe-west2`. Do not create another project or App Engine application. Google builds the container; no Dockerfile is needed. Use Node 26 locally.

Run `npm ci` and `npm test`. On PowerShell systems that block npm.ps1, use `npm.cmd`.

Enable App Engine Admin, Cloud Build, and Secret Manager APIs in the existing project. Store the Azure OpenAI key as a secret. Grant `roles/secretmanager.secretAccessor` on that secret to `comp3207-quiplash-516020@appspot.gserviceaccount.com`. Verify build and deploy identity permissions before deploying.

Add an `env_variables` mapping to app.yaml with your actual non-secret values:

```yaml
env_variables:
  BACKEND: "https://YOUR-FUNCTION-APP.azurewebsites.net/api"
  AZURE_OPENAI_ENDPOINT: "https://YOUR-RESOURCE.openai.azure.com"
  AZURE_OPENAI_MODEL: "YOUR-DEPLOYMENT-NAME"
  AZURE_OPENAI_API_VERSION: "YOUR-WORKING-API-VERSION"
  AZURE_OPENAI_API_KEY_SECRET_VERSION: "projects/comp3207-quiplash-516020/secrets/azure-openai-api-key/versions/1"
```

Use actual numbered secret versions. Keys are retrieved once before the server listens; access failures stop startup without printing secret contents. Configured secret references override local keys. Local development can continue using an untracked .env file without cloud access. The OpenAI API version is required, not defaulted.

Deploy with `npm run gdeploy -- --version=v1`. Use a new version name for subsequent releases. If gcloud is not on PATH, use PowerShell:

```powershell
& 'C:\Program Files (x86)\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd' app deploy app.yaml --project=comp3207-quiplash-516020 --version=v1
```

Open https://comp3207-quiplash-516020.nw.r.appspot.com. Verify static assets, a WebSocket HTTP 101 upgrade, and a complete three-player game including Azure AI generation and persisted scores. Test disconnect and login within 30 seconds. Inspect Cloud Logging for startup or Azure errors, without logging keys.

Keep one instance and route all traffic to one version. Deploy between games: restarts reset in-memory state, and rollback restores code rather than games. Stop superseded versions to avoid extra charges. Flexible does not scale to zero; configure billing alerts. WebSockets expire after one hour, requiring reconnection and login. Session affinity supports polling but does not share game state between instances.

Run `node scripts/check-deployment.cjs` to verify the public pages and secure Socket.IO handshake after deployment. This check does not create players or modify game state.

Prompt selection is performed at the start of every round. The target is half past API prompts and half new prompts (current player/audience submissions plus fresh AI). Odd totals alternate the extra slot across rounds. One unique AI prompt is required in the first round. Current-game submissions returned by the API count only as new, and assigned text cannot repeat. If past prompts are unavailable, new prompts fill those slots and the host sees a notice. If more new prompts are needed, the host can wait for submissions or explicitly request AI generation. API failures and failed round preparation leave the round unchanged. Late submissions become eligible for the next round.

### Switching API backends

For local testing, set `BACKEND=http://localhost:8181` and leave `AZURE_FUNCTIONS_ENDPOINT` unset or empty. To use Azure Functions, set `AZURE_FUNCTIONS_ENDPOINT` to its API base URL (including `/api` if required) and optionally set `AZURE_FUNCTION_API_KEY`. The Azure endpoint takes precedence over `BACKEND`; its key is sent only when that endpoint is selected. Restart the app after changing `.env`.

For cloud secret loading, set `AZURE_FUNCTION_API_KEY_SECRET_VERSION` to the Secret Manager version resource. It is loaded only when `AZURE_FUNCTIONS_ENDPOINT` is configured.
