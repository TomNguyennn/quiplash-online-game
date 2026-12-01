# Quiplash game template

Run `npm install` and `npm start`, then open `http://localhost:8080`. The Part 1 Python API must be running at `BACKEND` (default `http://localhost:8181`). Set `AZURE_FUNCTION_API_KEY` if the deployed Azure Function requires a key. Configure `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, and `AZURE_OPENAI_MODEL` (the deployment name) for prompt generation in the Node server; `AZURE_OPENAI_API_VERSION` defaults to `2024-12-01-preview`. Set `PORT` to change the game server port.

All participants log in through Socket.IO. The server assigns up to eight players and then audience. Players must each submit a prompt before the admin can start. The admin advances answers, voting, results, and scores through three rounds. The server broadcasts `game:state` and sends private assignments in `game:private`. Disconnects retain membership for 30 seconds to allow the same account to reconnect. Game state is in memory, so run one server instance.

Run `node --test test/auth-lobby.test.js` for the auth and lobby checks.
