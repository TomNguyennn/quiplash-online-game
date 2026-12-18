'use strict';

const auth = require('./src/modules/auth-service');
const promptService = require('./src/modules/prompt-service');
const playerService = require('./src/modules/player-service');
const aiPromptService = require('./src/modules/ai-prompt-service');
const { createGameState, addMember, removeMember, TOTAL_ROUNDS } = require('./src/game/game-state');
const { advance, visibleScores, finishGame } = require('./src/game/game-lifecycle');
const { prepareRound } = require('./src/game/prepare-round');
const { buildDisplayState } = require('./src/game/display-state');

const RECONNECT_WINDOW_MS = 5 * 60 * 1000;

function attachGame(io, { sessions } = {}) {
  let state = createGameState();
  const display = io.of ? io.of('/display') : null;
  display?.on('connection', socket => socket.emit('display:state', buildDisplayState(state)));
  const connections = new Map();
  const disconnectTimers = new Map();
  let advancing = false;

  function resetEmptyGame() {
    if (advancing || connections.size || disconnectTimers.size) return;
    state = createGameState();
    publish();
  }

  function publish() {
    display?.emit('display:state', buildDisplayState(state));
    const publicState = {
      promptShortage: state.promptShortage, promptNotice: state.promptNotice, phase: state.phase,
      round: state.round, isLastPrompt: state.promptIndex === state.prompts.length - 1,
      votingProgress: votingProgress(state),
      answerProgress: { received: state.prompts.reduce((total, prompt) => total + Object.keys(prompt.answers).length, 0), expected: state.prompts.reduce((total, prompt) => total + prompt.answerers.length, 0) },
      admin: state.admin,
      players: state.players.map(({ username }) => username),
      audience: state.audience.map(({ username }) => username),
      scores: visibleScores(state),
      participants: [...state.players, ...state.audience].map(({ username, connected, inactive, reconnectDeadline, submitted }) => ({ username, connected, inactive, reconnectDeadline, submitted })),
      cancelled: state.cancelled || [],
      winners: state.winners || [],
      prompt: state.prompts[state.promptIndex] && publicPrompt(state.prompts[state.promptIndex], state.phase),
    };
    io.emit('game:state', publicState);
    for (const [, socketId] of connections) {
      const socket = io.sockets.sockets.get(socketId);
      if (!socket) continue;
      const username = socket.data.username;
      socket.emit('game:private', {
        username,
        hasVoted: Boolean(state.prompts[state.promptIndex]?.votes[username]),
        role: [...state.players, ...state.audience].find(member => member.username === username)?.role,
        prompts: state.phase === 'answers' && !state.players.some(player => player.username === username && player.resumeAfterRound === state.round) ? state.prompts.filter(prompt => prompt.answerers.includes(username) && !prompt.answers[username]).map(prompt => ({ id: prompt.id, text: prompt.text })) : [],
      });
    }
  }

  io.on('connection', socket => {
    socket.use?.((packet, next) => {
      if (packet[0].startsWith('auth:') || connections.get(socket.data.username?.toLowerCase()) === socket.id) return next();
      const acknowledge = packet[packet.length - 1];
      if (typeof acknowledge === 'function') acknowledge(failure('No active game session.', 401));
    });
    socket.on('game:quit', ack => {
      const username = socket.data.username;
      if (!username || connections.get(username.toLowerCase()) !== socket.id) {
        if (typeof ack === 'function') ack(failure('No active game session.', 401));
        return;
      }
      socket.data.quit = true;
      connections.delete(username.toLowerCase());
      clearTimeout(disconnectTimers.get(username.toLowerCase()));
      disconnectTimers.delete(username.toLowerCase());
      const member = [...state.players, ...state.audience].find(item => item.username === username);
      if (member) {
        member.connected = false;
        member.inactive = true;
        delete member.reconnectDeadline;
      }
      if (state.phase === 'lobby') removeMember(state, username);
      if (state.admin === username || !state.players.some(player => player.username === state.admin && player.connected)) {
        state.admin = state.players.find(player => player.connected)?.username || null;
      }
      delete socket.data.username;
      delete socket.data.role;
      if (typeof ack === 'function') ack({ ok: true, message: 'You left the game.' });
      socket.disconnect(true);
      resetEmptyGame();
      publish();
    });
    socket.on('auth:register', async (credentials, ack) => respond(ack, () => sessions
      ? failure('Use HTTP registration.', 400) : auth.register(credentials)));
    socket.on('auth:login', async (credentials, ack) => {
      if (typeof ack !== 'function') return;
      try {
        const result = sessions
          ? { ok: true, player: socket.data.session }
          : await auth.login(credentials);
        if (socket.data.quit) return;
        if (!result.ok) return ack(result);
        const username = sessions ? result.player.username : credentials.username.trim();
        clearTimeout(disconnectTimers.get(username.toLowerCase()));
        disconnectTimers.delete(username.toLowerCase());
        const prior = connections.get(username.toLowerCase());
        if (prior && prior !== socket.id) io.sockets.sockets.get(prior)?.disconnect(true);
        socket.data.username = username;
        connections.set(username.toLowerCase(), socket.id);
        const { status, member } = addMember(state, { username, connected: true, submitted: false });
        if (member.inactive) member.resumeAfterRound = state.round;
        member.connected = true;
        member.inactive = false;
        delete member.reconnectDeadline;
        socket.data.username = member.username;
        if (!state.admin) state.admin = member.role === 'player' ? member.username : null;
        socket.data.role = member.role;
        ack({ ...result, role: member.role, membershipStatus: status });
        publish();
      } catch (error) { ack(failure(error)); }
    });

    socket.on('prompt:submit', async ({ text, tags } = {}, ack) => {
      if (typeof ack !== 'function') return;
      const username = socket.data.username;
      if (!username) return ack(failure('Log in first.', 401));
      const submittedGame = state;
      try {
        const result = await promptService.submitPrompt({ username, text, tags });
        if (submittedGame !== state || socket.data.quit) return ack(failure('The game session ended. Join the lobby again.', 409));
        if (!result.ok) return ack(result);
        const submittedPrompt = { text, source: 'game', tags, username };
        state.submittedPrompts.push(submittedPrompt);
        const member = [...state.players, ...state.audience].find(item => item.username === username);
        if (member) member.submitted = true;
        ack(result);
        publish();
      } catch (error) { ack(failure(error)); }
    });

    socket.on('game:start', async (options, ack) => {
      if (typeof options === 'function') { ack = options; options = {}; }
      if (typeof ack !== 'function') return;
      if (!isAdmin(socket, state) || advancing) return ack(failure('Only the available host can start the game.', 403));
      if (state.phase !== 'lobby' || state.players.some(player => !player.submitted)) return ack(failure('Every player must submit a prompt before starting.', 400));
      advancing = true;
      try {
        const result = await prepareRound(state, { getPrompts: promptService.getPrompts, generatePrompts: aiPromptService.generatePrompts }, options?.promptShortageAction);
        ack(result);
        publish();
      } catch (error) { ack(failure(error)); }
      finally { advancing = false; resetEmptyGame(); }
    });
    socket.on('answer:submit', ({ promptId, text } = {}, ack) => {
      if (typeof ack !== 'function') return;
      const prompt = state.prompts.find(item => item.id === promptId);
      const username = socket.data.username;
      const member = state.players.find(player => player.username === username);
      if (member?.resumeAfterRound === state.round) return ack(failure('You can answer from the next round.', 400));
      if (state.phase !== 'answers' || !prompt || !prompt.answerers.includes(username) || typeof text !== 'string' || !text.trim()) return ack(failure('Answer is not allowed now.', 400));
      prompt.answers[username] = text.trim().slice(0, 500);
      if (state.prompts.every(item => item.answerers.every(player => item.answers[player]))) state.phase = 'voting';
      ack({ ok: true, statusCode: 200, message: 'Answer submitted.' }); publish();
    });

    socket.on('vote:submit', ({ promptId, answerer } = {}, ack) => {
      if (typeof ack !== 'function') return;
      const prompt = state.prompts.find(item => item.id === promptId);
      const username = socket.data.username;
      if (!username || ![...state.players, ...state.audience].some(member => member.username === username && member.connected) || prompt !== state.prompts[state.promptIndex] || state.phase !== 'voting' || !prompt || prompt.id !== promptId || prompt.answerers.includes(username) || !prompt.answerers.includes(answerer) || prompt.votes[username]) return ack(failure('Vote is not allowed.', 400));
      prompt.votes[username] = answerer;
      ack({ ok: true, statusCode: 200, message: 'Vote recorded.' });
      publish();
    });

    socket.on('game:advance', async (options, ack) => {
      if (typeof options === 'function') { ack = options; options = {}; }
      if (typeof ack !== 'function') return;
      if (!isAdmin(socket, state)) return ack(failure('Only the admin can advance the game.', 403));
      if (advancing) return ack(failure('Game transition already in progress.', 409));
      advancing = true;
      try {
        if (state.phase === 'answers' && state.players.some(player => player.reconnectDeadline && state.prompts.some(prompt => prompt.answerers.includes(player.username) && !prompt.answers[player.username]))) throw new Error('Waiting for disconnected players to reconnect.');
        if (state.phase === 'scores' && state.round < TOTAL_ROUNDS) {
          const result = await prepareRound(state, { getPrompts: promptService.getPrompts, generatePrompts: aiPromptService.generatePrompts }, options?.promptShortageAction);
          ack(result);
          publish();
          return;
        }
        const result = advance(state);
        if (result?.finished) {
          publish();
          await persistFinalScores(result.finalScores);
        }
        ack({ ok: true, statusCode: 200, message: `Game moved to ${state.phase}.` }); publish();
      } catch (error) { ack(failure(error)); }
      finally { advancing = false; resetEmptyGame(); }
    });

    socket.on('game:end', async ack => {
      if (typeof ack !== 'function') return;
      if (!isAdmin(socket, state) || advancing || state.phase !== 'scores' || state.players.filter(player => player.connected).length >= 3) return ack(failure('Cannot end the game now.', 403));
      advancing = true;
      try {
        const result = finishGame(state);
        publish();
        await persistFinalScores(result.finalScores);
        ack({ ok: true, message: 'Game ended.' });
      } catch (error) { ack(failure(error)); }
      finally { advancing = false; resetEmptyGame(); }
    });

    socket.on('disconnect', () => {
      const username = socket.data.username;
      if (!username) return;
      if (connections.get(username.toLowerCase()) !== socket.id) return;
      connections.delete(username.toLowerCase());
      const member = [...state.players, ...state.audience].find(item => item.username === username);
      member.connected = false;
      member.reconnectDeadline = Date.now() + RECONNECT_WINDOW_MS;
      publish();
      disconnectTimers.set(username.toLowerCase(), setTimeout(() => {
        if (member.connected) return;
        delete member.reconnectDeadline;
        if (state.phase === 'lobby') removeMember(state, username);
        else member.inactive = true;
        if (state.admin === username) state.admin = state.players.find(player => player.connected)?.username || null;
        disconnectTimers.delete(username.toLowerCase());
        resetEmptyGame();
        publish();
      }, RECONNECT_WINDOW_MS));
    });
    socket.emit('game:state', { promptShortage: state.promptShortage, promptNotice: state.promptNotice, phase: state.phase, round: state.round, admin: state.admin, players: state.players.map(p => p.username), audience: state.audience.map(p => p.username), scores: visibleScores(state) });
  });
}


function publicPrompt(prompt, phase) {
  const showVotes = phase === 'results';
  return { id: prompt.id, text: prompt.text, answerers: prompt.answerers, answers: prompt.answerers.map(username => ({ id: username, username, text: prompt.answers[username] || '', ...(showVotes && { votes: Object.values(prompt.votes).filter(answerer => answerer === username).length }) })), ...(showVotes && { votes: Object.keys(prompt.votes).length }) };
}


function isAdmin(socket, state) { return socket.data.username && socket.data.username === state.admin; }
function failure(message, statusCode = 500) { return { ok: false, statusCode: typeof message === 'string' ? statusCode : message.statusCode || statusCode, message: typeof message === 'string' ? message : message.message }; }
async function respond(ack, callback) {
  if (typeof ack !== 'function') return;
  try { ack(await callback()); } catch (error) { ack(failure(error)); }
}

module.exports = attachGame;

function votingProgress(state) {
  const prompt = state.prompts[state.promptIndex];
  if (state.phase !== 'voting' || !prompt) return { cast: 0, eligible: 0 };
  const eligible = [...state.players, ...state.audience].filter(member => !prompt.answerers.includes(member.username) && (member.connected || prompt.votes[member.username]));
  return { cast: eligible.filter(member => prompt.votes[member.username]).length, eligible: eligible.length };
}



async function persistFinalScores(scores) {
  const failures = [];
  for (const [username, score] of Object.entries(scores)) {
    try {
      const result = await playerService.updateScore(username, score);
      if (!result.ok) failures.push(username);
    } catch { failures.push(username); }
  }
  if (failures.length) throw new Error('Final scores could not be saved for: ' + failures.join(', '));
}
