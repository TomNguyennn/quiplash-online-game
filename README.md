# Quiplash game template

Run `npm install` and `npm start`, then open `http://localhost:8080`. The Python API must be running at `BACKEND` (default `http://localhost:8181`). Set `FUNCTION_KEY` if the deployed Azure Function requires a key. Start the Azure OpenAI prompt service with `python3 server/ai/prompt_generator.py`; configure `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_KEY`, and `AZURE_OPENAI_DEPLOYMENT`. Set `PORT` to change the game server port.

All participants log in through Socket.IO. The server assigns up to eight players and then audience. Players must each submit a prompt before the admin can start. The admin advances answers, voting, results, and scores through three rounds. The server broadcasts `game:state` and sends private assignments in `game:private`. Disconnects retain membership for 30 seconds to allow the same account to reconnect. Game state is in memory, so run one server instance.

Run `node --test test/auth-lobby.test.js` for the auth and lobby checks.
