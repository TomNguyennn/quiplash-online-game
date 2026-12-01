'use strict';

const auth = require('./src/modules/auth-service');
const promptService = require('./src/modules/prompt-service');
const playerService = require('./src/modules/player-service');
const aiPromptService = require('./src/modules/ai-prompt-service');
const { createGameState, addMember, removeMember, startRound, TOTAL_ROUNDS } = require('./src/game/game-state');
const { buildPromptPool } = require('./src/game/prompt-pool');

function attachGame(io) {
  const state = createGameState();
  const connections = new Map();
  const disconnectTimers = new Map();

  function publish() {
    const publicState = {
      phase: state.phase,
      round: state.round,
      admin: state.admin,
      players: state.players.map(({ username }) => username),
      audience: state.audience.map(({ username }) => username),
      scores: state.scores,
      winners: state.winners || [],
      prompt: state.prompts[state.promptIndex] && publicPrompt(state.prompts[state.promptIndex], state.phase),
    };
    io.emit('game:state', publicState);
    for (const [username, socketId] of connections) {
      const socket = io.sockets.sockets.get(socketId);
      if (!socket) continue;
      socket.emit('game:private', {
        role: [...state.players, ...state.audience].find(member => member.username === username)?.role,
        prompts: state.phase === 'answers' ? state.prompts.filter(prompt => prompt.answerers.includes(username) && !prompt.answers[username]).map(prompt => ({ id: prompt.id, text: prompt.text })) : [],
      });
    }
  }

  io.on('connection', socket => {
    socket.on('auth:register', async (credentials, ack) => respond(ack, () => auth.register(credentials)));
    socket.on('auth:login', async (credentials, ack) => {
      if (typeof ack !== 'function') return;
      try {
        const result = await auth.login(credentials);
        if (!result.ok) return ack(result);
        const username = credentials.username.trim();
        clearTimeout(disconnectTimers.get(username.toLowerCase()));
        disconnectTimers.delete(username.toLowerCase());
        const prior = connections.get(username.toLowerCase());
        if (prior && prior !== socket.id) io.sockets.sockets.get(prior)?.disconnect(true);
        socket.data.username = username;
        connections.set(username.toLowerCase(), socket.id);
        const { status, member } = addMember(state, { username, connected: true, submitted: false });
        socket.data.role = member.role;
        ack({ ...result, role: member.role, membershipStatus: status });
        publish();
      } catch (error) { ack(failure(error)); }
    });

    socket.on('prompt:submit', async ({ text, tags } = {}, ack) => {
      if (typeof ack !== 'function') return;
      const username = socket.data.username;
      if (!username) return ack(failure('Log in first.', 401));
      try {
        const result = await promptService.submitPrompt({ username, text, tags });
        if (!result.ok) return ack(result);
        const submittedPrompt = { text, source: 'game', tags };
        state.submittedPrompts.push(submittedPrompt);
        const normalizedText = text.trim().toLocaleLowerCase();
        const alreadyInGame = state.usedPrompts.has(normalizedText)
          || state.prompts.some(prompt => prompt.text.trim().toLocaleLowerCase() === normalizedText)
          || state.allPrompts.some(prompt => prompt.text.trim().toLocaleLowerCase() === normalizedText);
        if (state.phase !== 'lobby' && state.phase !== 'game-over' && !alreadyInGame) state.allPrompts.push(submittedPrompt);
        const member = [...state.players, ...state.audience].find(item => item.username === username);
        if (member) member.submitted = true;
        ack(result);
        publish();
      } catch (error) { ack(failure(error)); }
    });

    socket.on('game:start', async (ack) => {
      if (typeof ack !== 'function') return;
      if (!isAdmin(socket, state)) return ack(failure('Only the admin can start the game.', 403));
      if (state.phase !== 'lobby' || state.players.length < 3) return ack(failure('At least three players are required.', 400));
      if (state.players.some(player => !player.submitted)) return ack(failure('Every player must submit a prompt before the game starts.', 400));
      try {
        const tags = [...new Set(state.submittedPrompts.flatMap(prompt => prompt.tags || []))];
        const [past, generated] = await Promise.all([
          tags.length ? promptService.getPrompts(state.players.map(player => player.username), tags) : [],
          aiPromptService.generatePrompts(10),
        ]);
        if (!generated.ok) {
          const error = new Error(generated.message);
          error.statusCode = generated.statusCode;
          throw error;
        }
        const oldPrompts = past.flatMap(prompt => (prompt.texts || []).filter(item => item.language === 'en').map(item => ({ text: item.text, source: 'past' })));
        const promptsPerRound = state.players.length % 2 ? state.players.length : state.players.length / 2;
        const totalPromptsNeeded = promptsPerRound * TOTAL_ROUNDS;
        const buildPool = prompts => buildPromptPool({
          past: oldPrompts,
          submitted: state.submittedPrompts,
          generated: prompts,
          promptsPerRound,
          rounds: TOTAL_ROUNDS,
        });
        state.allPrompts = buildPool(generated.prompts);

        if (state.allPrompts.length < totalPromptsNeeded) {
          const additional = await aiPromptService.generatePrompts(totalPromptsNeeded - state.allPrompts.length);
          if (!additional.ok) {
            const error = new Error(additional.message);
            error.statusCode = additional.statusCode;
            throw error;
          }
          state.allPrompts = buildPool([...generated.prompts, ...additional.prompts]);
        }

        if (state.allPrompts.length < totalPromptsNeeded) {
          throw new Error('Not enough prompts are available to start all game rounds.');
        }
        startRound(state, state.allPrompts.splice(0, promptsPerRound));
        ack({ ok: true, statusCode: 200, message: 'Game started.' });
        publish();
      } catch (error) { ack(failure(error)); }
    });

    socket.on('answer:submit', ({ promptId, text } = {}, ack) => {
      if (typeof ack !== 'function') return;
      const prompt = state.prompts.find(item => item.id === promptId);
      const username = socket.data.username;
      if (state.phase !== 'answers' || !prompt || !prompt.answerers.includes(username) || typeof text !== 'string' || !text.trim()) return ack(failure('Answer is not allowed now.', 400));
      prompt.answers[username] = text.trim().slice(0, 500);
      if (state.prompts.every(item => item.answerers.every(player => item.answers[player]))) state.phase = 'voting';
      ack({ ok: true, statusCode: 200, message: 'Answer submitted.' }); publish();
    });

    socket.on('vote:submit', ({ promptId, answerer } = {}, ack) => {
      if (typeof ack !== 'function') return;
      const prompt = state.prompts.find(item => item.id === promptId);
      const username = socket.data.username;
      if (state.phase !== 'voting' || !prompt || prompt.id !== promptId || prompt.answerers.includes(username) || !prompt.answerers.includes(answerer) || prompt.votes[username]) return ack(failure('Vote is not allowed.', 400));
      prompt.votes[username] = answerer;
      ack({ ok: true, statusCode: 200, message: 'Vote recorded.' });
      publish();
    });

    socket.on('game:advance', async (ack) => {
      if (typeof ack !== 'function') return;
      if (!isAdmin(socket, state)) return ack(failure('Only the admin can advance the game.', 403));
      try {
        const result = advance(state);
        if (result?.finished) {
          for (const player of state.players) await playerService.updateScore(player.username, result.finalScores[player.username]);
        }
        ack({ ok: true, statusCode: 200, message: `Game moved to ${state.phase}.` }); publish();
      } catch (error) { ack(failure(error)); }
    });

    socket.on('disconnect', () => {
      const username = socket.data.username;
      if (!username) return;
      connections.delete(username.toLowerCase());
      disconnectTimers.set(username.toLowerCase(), setTimeout(() => {
        removeMember(state, username);
        disconnectTimers.delete(username.toLowerCase());
        publish();
      }, 30000));
    });
    socket.emit('game:state', { phase: state.phase, round: state.round, admin: state.admin, players: state.players.map(p => p.username), audience: state.audience.map(p => p.username), scores: state.scores });
  });
}

function advance(state) {
  if (state.phase === 'answers') {
    for (const prompt of state.prompts) prompt.answerers = prompt.answerers.filter(player => prompt.answers[player]);
    state.prompts = state.prompts.filter(prompt => prompt.answerers.length === 2);
    state.phase = state.prompts.length ? 'voting' : 'scores';
  } else if (state.phase === 'voting') {
    const prompt = state.prompts[state.promptIndex];
    const voteCounts = Object.fromEntries(prompt.answerers.map(username => [username, 0]));
    for (const answerer of Object.values(prompt.votes)) voteCounts[answerer] += 1;
    for (const [username, votes] of Object.entries(voteCounts)) {
      state.scores[username] += state.round * votes * 100;
    }
    state.phase = 'results';
  } else if (state.phase === 'results') {
    state.promptIndex += 1;
    state.phase = state.promptIndex < state.prompts.length ? 'voting' : 'scores';
  } else if (state.phase === 'scores') {
    if (state.round >= TOTAL_ROUNDS) {
      state.winners = getWinners(state.scores);
      const finalScores = { ...state.scores };
      state.phase = 'game-over';
      return { finished: true, finalScores };
    } else {
      const perRound = state.players.length % 2 ? state.players.length : state.players.length / 2;
      startRound(state, state.allPrompts.splice(0, perRound));
    }
  } else if (state.phase === 'game-over') {
    state.phase = 'lobby'; state.round = 0; state.prompts = []; state.submittedPrompts = [];
    state.allPrompts = []; state.usedPrompts.clear();
    state.players.forEach(player => { player.submitted = false; });
    state.scores = Object.fromEntries(state.players.map(player => [player.username, 0]));
    state.winners = [];
    return { finished: false };
  } else throw new Error('Game cannot advance in this phase.');
}

function publicPrompt(prompt, phase) {
  const showVotes = phase === 'results';
  return { id: prompt.id, text: prompt.text, answerers: prompt.answerers, answers: prompt.answerers.map(username => ({ id: username, username, text: prompt.answers[username] || '', ...(showVotes && { votes: Object.values(prompt.votes).filter(answerer => answerer === username).length }) })), ...(showVotes && { votes: Object.keys(prompt.votes).length }) };
}

function getWinners(scores) {
  const highestScore = Math.max(...Object.values(scores));
  return Object.keys(scores).filter(username => scores[username] === highestScore);
}

function isAdmin(socket, state) { return socket.data.username && socket.data.username === state.admin; }
function failure(message, statusCode = 500) { return { ok: false, statusCode: typeof message === 'string' ? statusCode : message.statusCode || statusCode, message: typeof message === 'string' ? message : message.message }; }
async function respond(ack, callback) {
  if (typeof ack !== 'function') return;
  try { ack(await callback()); } catch (error) { ack(failure(error)); }
}

module.exports = attachGame;
