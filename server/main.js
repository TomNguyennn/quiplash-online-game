'use strict';

const auth = require('./src/modules/auth-service');
const promptService = require('./src/modules/prompt-service');
const playerService = require('./src/modules/player-service');
const aiPromptService = require('./src/modules/ai-prompt-service');
const { createGameState, addMember, removeMember, TOTAL_ROUNDS } = require('./src/game/game-state');
const { advance, visibleScores, finishGame } = require('./src/game/game-lifecycle');
const { prepareRound } = require('./src/game/prepare-round');
const { buildDisplayState } = require('./src/game/display-state');
const { createGameOperation, findGameOperation, recordGameOperation } = require('./src/modules/idempotency');
const { EventEmitter } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const telemetry = require('./src/modules/telemetry');

const RECONNECT_WINDOW_MS = 5 * 60 * 1000;

function attachGame(io, options = {}) {
  const { sessions, roomCode, initialState } = options;
  if (options.rooms && !roomCode) {
    return attachRoomGames(io, options);
  }
  let state = restoreGameState(initialState && 'state' in initialState ? initialState.state : initialState);
  state.operationReceipts ||= {};
  let roomEtag = initialState?.etag;
  let stateCurrent = true;
  const scorePersistenceWorkerId = randomUUID();
  const roundPreparationWorkerId = randomUUID();
  const runningRoundPreparations = new Set();
  const roundPreparationTimers = new Map();
  let scorePersistenceTimer;
  const display = io.of ? io.of('/display') : null;
  display?.on('connection', socket => socket.emit('display:state', buildDisplayState(state)));
  const connections = new Map();
  const socketListeners = new WeakMap();
  const disconnectTimers = new Map();
  let advancing = false;
  let persistence = Promise.resolve();
  let commandQueue = Promise.resolve();
  let activeCommand;

  function onGame(socket, event, listener) {
    socket.on(event, listener);
    socketListeners.get(socket)?.push([event, listener]);
  }

  function registerSerializedCommand(socket, event, handler) {
    onGame(socket, event, (...arguments_) => {
      return commandQueue = commandQueue.catch(() => {}).then(() => handler(...arguments_));
    });
  }

  function registerCommand(socket, event, handler) {
    onGame(socket, event, (...arguments_) => {
      if (!roomCode) return handler(...arguments_);
      const acknowledgementIndex = arguments_.findLastIndex(value => typeof value === 'function');
      if (acknowledgementIndex < 0) return;
      const originalAcknowledge = arguments_[acknowledgementIndex];
      const commandStartedAt = performance.now();
      let acknowledged = false;
      const acknowledge = result => {
        if (!acknowledged) {
          acknowledged = true;
          telemetry.record('socket_operation', {
            operation: event,
            outcome: result?.ok ? 'success' : 'failure',
            statusCode: result?.statusCode,
            durationMs: performance.now() - commandStartedAt,
          });
        }
        originalAcknowledge(result);
      };
      const payload = arguments_[0] && typeof arguments_[0] === 'object' ? arguments_[0] : {};
      let operation;
      try {
        const actorId = socket.data.session?.playerId || socket.data.session?.id || socket.data.username;
        operation = createGameOperation(actorId, event, payload.idempotencyKey, payload);
      } catch (error) {
        acknowledge(failure(error));
        return;
      }
      return commandQueue = commandQueue.catch(() => {}).then(async () => {
        if (!stateCurrent && !options.loadState) {
          acknowledge(failure('Room state could not be reloaded.', 503));
          return;
        }
        if (options.loadState) {
          try {
            const latest = await options.loadState(roomCode);
            if (!stateCurrent && !latest?.etag) throw new Error('Room state could not be reloaded.');
            if (latest?.etag && (!stateCurrent || latest.etag !== roomEtag)) {
              state = restoreGameState(latest.state);
              roomEtag = latest.etag;
              stateCurrent = true;
              for (const member of [...state.players, ...state.audience]) {
                if (!member.connected && member.reconnectDeadline) scheduleDisconnectExpiry(member);
              }
              broadcast();
            }
          } catch (error) {
            acknowledge(failure(error));
            return;
          }
        }
        if (event !== 'auth:login') {
          const member = [...state.players, ...state.audience]
            .find(value => value.username.toLowerCase() === socket.data.username?.toLowerCase());
          if (!member || member.connectionLeaseId !== socket.id) {
            acknowledge(failure('This connection was replaced. Rejoin the room to continue.', 409));
            return;
          }
        }
        const existing = findGameOperation(state, operation);
        if (existing) {
          if (existing.requestHash !== operation.requestHash) {
            acknowledge(failure('Idempotency key was already used for different input.', 409));
          } else {
            if (existing.result?.status === 'pending' && state.pendingRoundPreparation?.operation.id === operation.id) {
              startRoundPreparationWorker(operation.id);
            }
            broadcast();
            acknowledge(existing.result);
          }
          return;
        }
        if (state.roomClosedAt) {
          acknowledge(failure('This room has closed.', 410));
          return;
        }
        if (state.pendingScorePersistence) {
          if (state.pendingScorePersistence.operation.id !== operation.id) {
            acknowledge(failure('Final scores are still being saved.', 409));
            return;
          }
          activeCommand = operation;
          try {
            const result = await completePendingScorePersistence();
            acknowledge(result);
          } catch (error) {
            acknowledge(failure(error));
          } finally {
            activeCommand = undefined;
          }
          return;
        }
        if (state.pendingRoundPreparation && event !== 'auth:login') {
          acknowledge(failure('A round is still being prepared.', 409));
          return;
        }
        activeCommand = operation;
        try {
          arguments_[acknowledgementIndex] = acknowledge;
          await handler(...arguments_);
        } finally {
          activeCommand = undefined;
        }
      });
    });
  }

  for (const member of [...state.players, ...state.audience]) {
    if (!member.connected && member.reconnectDeadline) scheduleDisconnectExpiry(member);
  }

  function scheduleDisconnectExpiry(member) {
    const username = member.username;
    const key = username.toLowerCase();
    const reconnectDeadline = member.reconnectDeadline;
    clearTimeout(disconnectTimers.get(key));
    const delay = Math.max(0, reconnectDeadline - Date.now());
    const timer = setTimeout(() => {
      const expireReservation = async () => {
        const currentMember = [...state.players, ...state.audience]
          .find(value => value.username.toLowerCase() === key);
        if (!currentMember || currentMember.connected ||
            currentMember.reconnectDeadline !== reconnectDeadline) return;
        const previousCommand = activeCommand;
        if (roomCode) {
          const operationKey = createHash('sha256')
            .update(`${roomCode}:${key}:${reconnectDeadline}`).digest('hex');
          activeCommand = createGameOperation(currentMember.id || key,
            'room:reservation-expire', operationKey, { username: key, reconnectDeadline });
          if (findGameOperation(state, activeCommand)) {
            activeCommand = previousCommand;
            return;
          }
        }
        delete currentMember.reconnectDeadline;
        delete currentMember.connectionLeaseId;
        if (state.phase === 'lobby') removeMember(state, currentMember.username);
        else currentMember.inactive = true;
        if (state.admin === currentMember.username) {
          state.admin = state.players.find(player => player.connected)?.username || null;
        }
        disconnectTimers.delete(key);
        try {
          const result = { ok: true, message: 'Reconnect reservation expired.' };
          if (!advancing && !hasConnectedMembers() && !disconnectTimers.size && !state.pendingScorePersistence) {
            resetEmptyGame(result);
          } else {
            await publish(result);
          }
        } finally {
          activeCommand = previousCommand;
        }
      };
      const expiry = roomCode
        ? commandQueue.catch(() => {}).then(expireReservation)
        : expireReservation();
      commandQueue = roomCode ? expiry.catch(() => {}) : commandQueue;
      expiry.catch(error => console.error('Could not persist expired reservation:', error.statusCode || 'storage error'));
    }, delay);
    timer.unref?.();
    disconnectTimers.set(key, timer);
  }

  function resetEmptyGame(operationResult) {
    if (advancing || hasConnectedMembers() || disconnectTimers.size || state.pendingScorePersistence) return;
    const operationReceipts = state.operationReceipts || {};
    state = createGameState();
    state.operationReceipts = operationReceipts;
    publish(operationResult).catch(error => console.error('Could not persist empty room state:', error.statusCode || 'storage error'));
  }

  function hasConnectedMembers() {
    return [...state.players, ...state.audience].some(member => member.connected);
  }

  async function publish(operationResult) {
    if (!stateCurrent) throw new Error('Room state must be reloaded before saving.');
    if (activeCommand && operationResult?.ok) recordGameOperation(state, activeCommand, operationResult);
    if (roomCode && options.saveState) {
      const snapshot = serializeGameState(state);
      const expectedEtag = roomEtag;
      const write = persistence.then(() => options.saveState(roomCode, snapshot, expectedEtag)).catch(async error => {
        stateCurrent = false;
        if (options.loadState) {
          const latest = await options.loadState(roomCode);
          if (!latest?.etag) throw new Error('Room state could not be reloaded.');
          state = restoreGameState(latest.state);
          roomEtag = latest.etag;
          stateCurrent = true;
          for (const member of [...state.players, ...state.audience]) {
            if (!member.connected && member.reconnectDeadline) scheduleDisconnectExpiry(member);
          }
          broadcast();
        }
        throw error;
      });
      persistence = write.catch(() => {});
      const saved = await write;
      if (saved?.etag) roomEtag = saved.etag;
    }
    broadcast();
    return { ok: true };
  }

  async function completePendingScorePersistence() {
    let pending = state.pendingScorePersistence;
    if (!pending) return undefined;
    const previousCommand = activeCommand;
    if (roomCode && options.claimPendingScorePersistence) {
      const claim = await options.claimPendingScorePersistence(roomCode, scorePersistenceWorkerId);
      if (!claim) {
        scheduleScorePersistenceRetry();
        if (activeCommand) {
          throw Object.assign(new Error('Final scores are being saved by another worker.'), {
            statusCode: 409,
          });
        }
        return undefined;
      }
      state = restoreGameState(claim.state);
      roomEtag = claim.etag;
      pending = state.pendingScorePersistence;
      if (!pending) return undefined;
    }
    activeCommand = pending.operation;
    try {
      await persistFinalScores(pending.scores, pending.gameId);
      if (roomCode && options.loadOwnedPendingScorePersistence) {
        const ownedSnapshot = await options.loadOwnedPendingScorePersistence(
          roomCode, scorePersistenceWorkerId, pending.operation?.id,
        );
        if (!ownedSnapshot) {
          throw Object.assign(new Error('Final score worker lease expired before commit.'), {
            statusCode: 409,
          });
        }
        state = restoreGameState(ownedSnapshot.state);
        roomEtag = ownedSnapshot.etag;
        pending = state.pendingScorePersistence;
      }
      if (pending.operation) recordGameOperation(state, pending.operation, pending.result);
      delete state.pendingScorePersistence;
      await publish();
      clearTimeout(scorePersistenceTimer);
      scorePersistenceTimer = undefined;
      resetEmptyGame();
      return pending.result;
    } finally {
      activeCommand = previousCommand;
    }
  }

  async function scheduleScorePersistenceRetry() {
    if (!options.loadState || scorePersistenceTimer) return;
    let delay = 1000;
    try {
      const latest = await options.loadState(roomCode);
      const pending = latest?.state?.pendingScorePersistence;
      if (!pending) return;
      delay = Math.max(100, (pending.lease?.expiresAt || Date.now()) - Date.now() + 50);
    } catch (error) {
      console.error('Could not schedule final score persistence:', error.statusCode || 'storage error');
    }
    scorePersistenceTimer = setTimeout(() => {
      scorePersistenceTimer = undefined;
      commandQueue = commandQueue.catch(() => {}).then(() => completePendingScorePersistence())
        .catch(error => {
          console.error('Could not resume final score persistence:', error.statusCode || 'storage error');
          return scheduleScorePersistenceRetry();
        });
    }, delay);
    scorePersistenceTimer.unref?.();
  }

  async function beginRoundPreparation(action, acknowledge) {
    if (!options.claimPendingRoundPreparation || !options.loadOwnedPendingRoundPreparation || !options.loadState) {
      acknowledge(failure('Durable round preparation is unavailable.', 503));
      return;
    }
    const operation = activeCommand;
    const operationId = operation.id;
    const pendingResult = {
      ok: true,
      statusCode: 202,
      message: 'Round preparation started.',
      operationId,
      status: 'pending',
    };
    state.pendingRoundPreparation = {
      operation,
      action,
      startedAt: Date.now(),
    };
    recordGameOperation(state, operation, pendingResult);
    try {
      await publish();
    } catch (error) {
      delete state.pendingRoundPreparation;
      delete state.operationReceipts[operationId];
      acknowledge(failure(error));
      return;
    }

    acknowledge(pendingResult);
    startRoundPreparationWorker(operationId);
  }

  async function runRoundPreparation(operationId) {
    if (!options.claimPendingRoundPreparation || !options.loadOwnedPendingRoundPreparation) return;
    let claim;
    try {
      claim = await options.claimPendingRoundPreparation(roomCode, roundPreparationWorkerId);
      if (!claim) {
        const latest = await options.loadState(roomCode);
        const pending = latest?.state?.pendingRoundPreparation;
        if (pending?.operation?.id === operationId) {
          const retryAfter = pending.lease
            ? Math.max(100, pending.lease.expiresAt - Date.now() + 50)
            : 100;
          scheduleRoundPreparationRetry(operationId, retryAfter);
        }
        return;
      }
      state = restoreGameState(claim.state);
      roomEtag = claim.etag;
      const pending = state.pendingRoundPreparation;
      if (!pending || pending.operation.id !== operationId) return;

      const preparedState = restoreGameState(serializeGameState(state));
      const preparationResult = await prepareRound(preparedState, {
        getPrompts: promptService.getPrompts,
        generatePrompts: aiPromptService.generatePrompts,
      }, pending.action);
      const ownedSnapshot = await options.loadOwnedPendingRoundPreparation(
        roomCode, roundPreparationWorkerId, operationId,
      );
      if (!ownedSnapshot) return;

      const latestState = restoreGameState(ownedSnapshot.state);
      if (!sameConnectedRoster(latestState, preparedState)) {
        throw Object.assign(new Error('Players changed while preparing the round. Please retry.'), {
          statusCode: 409,
        });
      }
      latestState.phase = preparedState.phase;
      latestState.round = preparedState.round;
      latestState.assignedSlots = preparedState.assignedSlots;
      latestState.promptShortage = preparedState.promptShortage;
      latestState.promptNotice = preparedState.promptNotice;
      latestState.usedPrompts = preparedState.usedPrompts;
      latestState.prompts = preparedState.prompts;
      latestState.promptIndex = preparedState.promptIndex;
      latestState.cancelled = preparedState.cancelled;
      delete latestState.pendingRoundPreparation;
      const result = {
        ...preparationResult,
        operationId,
        status: preparationResult.ok ? 'completed' : 'failed',
      };
      recordGameOperation(latestState, pending.operation, result);
      state = latestState;
      roomEtag = ownedSnapshot.etag;
      await publish();
    } catch (error) {
      const ownedSnapshot = await options.loadOwnedPendingRoundPreparation(
        roomCode, roundPreparationWorkerId, operationId,
      ).catch(() => undefined);
      if (!ownedSnapshot) return;
      state = restoreGameState(ownedSnapshot.state);
      roomEtag = ownedSnapshot.etag;
      const pending = state.pendingRoundPreparation;
      if (!pending || pending.operation.id !== operationId) return;
      delete state.pendingRoundPreparation;
      const result = {
        ...failure(error),
        operationId,
        status: 'failed',
      };
      recordGameOperation(state, pending.operation, result);
      await publish();
    } finally {
      advancing = false;
      resetEmptyGame();
    }
  }

  function scheduleRoundPreparationRetry(operationId, delay) {
    clearTimeout(roundPreparationTimers.get(operationId));
    const timer = setTimeout(() => {
      roundPreparationTimers.delete(operationId);
      if (runningRoundPreparations.has(operationId)) return;
      advancing = true;
      runningRoundPreparations.add(operationId);
      runRoundPreparation(operationId)
        .catch(error => console.error('Could not resume round preparation:', error.statusCode || 'storage error'))
        .finally(() => runningRoundPreparations.delete(operationId));
    }, delay);
    timer.unref?.();
    roundPreparationTimers.set(operationId, timer);
  }

  function startRoundPreparationWorker(operationId) {
    if (runningRoundPreparations.has(operationId)) return;
    runningRoundPreparations.add(operationId);
    setImmediate(() => runRoundPreparation(operationId)
      .catch(error => console.error('Could not prepare room round:', error.statusCode || 'storage error'))
      .finally(() => runningRoundPreparations.delete(operationId)));
  }

  function broadcast() {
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
    for (const member of [...state.players, ...state.audience]) {
      if (!member.connected || !member.connectionLeaseId) continue;
      const username = member.username;
      const privateState = {
        username,
        hasVoted: Boolean(state.prompts[state.promptIndex]?.votes[username]),
        role: member.role,
        prompts: state.phase === 'answers' && !state.players.some(player => player.username === username && player.resumeAfterRound === state.round) ? state.prompts.filter(prompt => prompt.answerers.includes(username) && !prompt.answers[username]).map(prompt => ({ id: prompt.id, text: prompt.text })) : [],
      };
      if (io.to) io.to(member.connectionLeaseId).emit('game:private', privateState);
      else io.sockets.sockets.get(member.connectionLeaseId)?.emit('game:private', privateState);
    }
  }

  io.on('connection', socket => {
    const listeners = [];
    let leaseTimer;
    socketListeners.set(socket, listeners);
    if (!roomCode) socket.use?.((packet, next) => {
      if (roomCode && socket.data.roomId !== roomCode) return next(new Error('Socket is not in this room.'));
      if (packet[0].startsWith('auth:') || connections.get(socket.data.username?.toLowerCase()) === socket.id) return next();
      const acknowledge = packet[packet.length - 1];
      if (typeof acknowledge === 'function') acknowledge(failure('No active game session.', 401));
    });
    registerCommand(socket, 'game:quit', async (payload, ack) => {
      if (typeof payload === 'function') { ack = payload; payload = {}; }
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
        delete member.connectionLeaseId;
      }
      if (state.phase === 'lobby') removeMember(state, username);
      if (state.admin === username || !state.players.some(player => player.username === state.admin && player.connected)) {
        state.admin = state.players.find(player => player.connected)?.username || null;
      }
      delete socket.data.username;
      delete socket.data.role;
      const result = { ok: true, message: 'You left the game.' };
      try { await publish(result); }
      catch (error) {
        if (typeof ack === 'function') ack(failure(error));
        return;
      }
      if (typeof ack === 'function') ack(result);
      socket.disconnect(true);
      resetEmptyGame();
    });
    onGame(socket, 'auth:register', async (credentials, ack) => respond(ack, () => sessions
      ? failure('Use HTTP registration.', 400) : auth.register(credentials)));
    onGame(socket, 'game:operation:status', async ({ operationId } = {}, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      const actorId = socket.data.session?.playerId;
      if (!actorId || typeof operationId !== 'string' || !/^[a-f0-9]{64}$/.test(operationId)) {
        acknowledge(failure('Operation was not found.', 404));
        return;
      }
      try {
        const latest = options.loadState ? await options.loadState(roomCode) : { state };
        const latestState = restoreGameState(latest?.state);
        const member = [...latestState.players, ...latestState.audience]
          .find(value => value.id === actorId && value.connectionLeaseId === socket.id);
        const receipt = latestState.operationReceipts?.[operationId];
        if (!member || receipt?.actorId !== actorId) {
          acknowledge(failure('Operation was not found.', 404));
          return;
        }
        acknowledge(receipt.result);
      } catch (error) {
        acknowledge(failure(error));
      }
    });
    const registerLogin = roomCode ? registerCommand : registerSerializedCommand;
    registerLogin(socket, 'auth:login', async (credentials = {}, ack) => {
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
        const replacedConnectionId = member.connectionLeaseId;
        if (socket.data.session?.playerId) member.id = socket.data.session.playerId;
        if (member.inactive) member.resumeAfterRound = state.round;
        member.connected = true;
        member.inactive = false;
        member.connectionLeaseId = socket.id;
        if (roomCode) member.leaseExpiresAt = Date.now() + RECONNECT_WINDOW_MS;
        delete member.reconnectDeadline;
        socket.data.username = member.username;
        if (!state.admin) state.admin = member.role === 'player' ? member.username : null;
        socket.data.role = member.role;
        const response = { ok: true, player: { username: member.username },
          role: member.role, membershipStatus: status };
        await publish(response);
        if (options.renewLease && socket.data.session?.playerId) {
          clearInterval(leaseTimer);
          leaseTimer = setInterval(() => options.renewLease(roomCode, socket.data.session.playerId, socket.id)
            .then(renewed => { if (!renewed) clearInterval(leaseTimer); })
            .catch(error => console.error('Could not renew room lease:', error.statusCode || 'storage error')),
          60 * 1000);
          leaseTimer.unref?.();
        }
        if (replacedConnectionId && replacedConnectionId !== socket.id) {
          io.disconnectSocket?.(replacedConnectionId);
        }
        ack(response);
      } catch (error) { ack(failure(error)); }
    });

    registerCommand(socket, 'prompt:submit', async ({ text, tags, idempotencyKey } = {}, ack) => {
      if (typeof ack !== 'function') return;
      const username = socket.data.username;
      if (!username) return ack(failure('Log in first.', 401));
      if (state.submittedPrompts.filter(prompt => prompt.username === username).length >= 4) {
        return ack(failure('This game already has four prompts from you.', 409));
      }
      const submittedGame = state;
      try {
        const result = await promptService.submitPrompt({ username, text, tags, idempotencyKey });
        if (submittedGame !== state || socket.data.quit) return ack(failure('The game session ended. Join the lobby again.', 409));
        if (!result.ok) return ack(result);
        const submittedPrompt = { text, source: 'game', tags, username };
        state.submittedPrompts.push(submittedPrompt);
        const member = [...state.players, ...state.audience].find(item => item.username === username);
        if (member) member.submitted = true;
        await publish(result);
        ack(result);
      } catch (error) { ack(failure(error)); }
    });

    registerCommand(socket, 'game:start', async (options, ack) => {
      if (typeof options === 'function') { ack = options; options = {}; }
      if (typeof ack !== 'function') return;
      if (!isAdmin(socket, state) || advancing) return ack(failure('Only the available host can start the game.', 403));
      if (state.roomReadyForNewGame === false) return ack(failure('This room is ending; create a new room.', 410));
      if (state.phase !== 'lobby' || state.players.some(player => !player.submitted)) return ack(failure('Every player must submit a prompt before starting.', 400));
      advancing = true;
      let preparationDeferred = false;
      try {
        if (roomCode) {
          preparationDeferred = true;
          await beginRoundPreparation(options?.promptShortageAction, ack);
          return;
        }
        const result = await prepareRound(state, { getPrompts: promptService.getPrompts, generatePrompts: aiPromptService.generatePrompts }, options?.promptShortageAction);
        await publish(result);
        ack(result);
      } catch (error) { ack(failure(error)); }
      finally { if (!preparationDeferred) advancing = false; resetEmptyGame(); }
    });
    registerCommand(socket, 'answer:submit', async ({ promptId, text } = {}, ack) => {
      if (typeof ack !== 'function') return;
      const prompt = state.prompts.find(item => item.id === promptId);
      const username = socket.data.username;
      const member = state.players.find(player => player.username === username);
      if (member?.resumeAfterRound === state.round) return ack(failure('You can answer from the next round.', 400));
      if (state.phase !== 'answers' || !prompt || !prompt.answerers.includes(username) || typeof text !== 'string' || !text.trim()) return ack(failure('Answer is not allowed now.', 400));
      prompt.answers[username] = text.trim().slice(0, 500);
      if (state.prompts.every(item => item.answerers.every(player => item.answers[player]))) state.phase = 'voting';
      const result = { ok: true, statusCode: 200, message: 'Answer submitted.' };
      try { await publish(result); ack(result); }
      catch (error) { ack(failure(error)); }
    });

    registerCommand(socket, 'vote:submit', async ({ promptId, answerer } = {}, ack) => {
      if (typeof ack !== 'function') return;
      const prompt = state.prompts.find(item => item.id === promptId);
      const username = socket.data.username;
      if (!username || ![...state.players, ...state.audience].some(member => member.username === username && member.connected) || prompt !== state.prompts[state.promptIndex] || state.phase !== 'voting' || !prompt || prompt.id !== promptId || prompt.answerers.includes(username) || !prompt.answerers.includes(answerer) || prompt.votes[username]) return ack(failure('Vote is not allowed.', 400));
      prompt.votes[username] = answerer;
      const result = { ok: true, statusCode: 200, message: 'Vote recorded.' };
      try { await publish(result); ack(result); }
      catch (error) { ack(failure(error)); }
    });

    registerCommand(socket, 'game:advance', async (options, ack) => {
      if (typeof options === 'function') { ack = options; options = {}; }
      if (typeof ack !== 'function') return;
      if (!isAdmin(socket, state)) return ack(failure('Only the admin can advance the game.', 403));
      if (advancing) return ack(failure('Game transition already in progress.', 409));
      advancing = true;
      let preparationDeferred = false;
      try {
        if (state.phase === 'answers' && state.players.some(player => player.reconnectDeadline && state.prompts.some(prompt => prompt.answerers.includes(player.username) && !prompt.answers[player.username]))) throw new Error('Waiting for disconnected players to reconnect.');
        if (state.phase === 'scores' && state.round < TOTAL_ROUNDS) {
          if (roomCode) {
            preparationDeferred = true;
            await beginRoundPreparation(options?.promptShortageAction, ack);
            return;
          }
          const result = await prepareRound(state, { getPrompts: promptService.getPrompts, generatePrompts: aiPromptService.generatePrompts }, options?.promptShortageAction);
          await publish(result);
          ack(result);
          return;
        }
        const result = advance(state);
        const response = { ok: true, statusCode: 200, message: `Game moved to ${state.phase}.` };
        if (result?.finished) {
          state.pendingScorePersistence = {
            operation: activeCommand,
            result: response,
            scores: result.finalScores,
            gameId: state.gameId,
          };
          await publish();
          await completePendingScorePersistence();
        } else {
          await publish(response);
        }
        ack(response);
      } catch (error) { ack(failure(error)); }
      finally { if (!preparationDeferred) advancing = false; resetEmptyGame(); }
    });

    registerCommand(socket, 'game:end', async (payload, ack) => {
      if (typeof payload === 'function') { ack = payload; payload = {}; }
      if (typeof ack !== 'function') return;
      if (!isAdmin(socket, state) || advancing || state.phase !== 'scores' || state.players.filter(player => player.connected).length >= 3) return ack(failure('Cannot end the game now.', 403));
      advancing = true;
      try {
        const result = finishGame(state);
        const response = { ok: true, message: 'Game ended.' };
        state.pendingScorePersistence = {
          operation: activeCommand,
          result: response,
          scores: result.finalScores,
          gameId: state.gameId,
        };
        await publish();
        await completePendingScorePersistence();
        ack(response);
      } catch (error) { ack(failure(error)); }
      finally { advancing = false; resetEmptyGame(); }
    });

    const disconnect = () => {
      clearInterval(leaseTimer);
      const username = socket.data.username;
      if (!username) return;
      const persistDisconnect = async () => {
        const key = username.toLowerCase();
        if (connections.get(key) !== socket.id) return;
        if (roomCode) {
          const operationKey = createHash('sha256').update(socket.id).digest('hex');
          const operation = createGameOperation(socket.data.session?.playerId || key,
            'socket:disconnect', operationKey, { roomCode });
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const latest = await options.loadState?.(roomCode);
            if (latest?.etag && latest.etag !== roomEtag) {
              state = restoreGameState(latest.state);
              roomEtag = latest.etag;
              for (const member of [...state.players, ...state.audience]) {
                if (!member.connected && member.reconnectDeadline) scheduleDisconnectExpiry(member);
              }
              broadcast();
            }
            if (findGameOperation(state, operation)) {
              if (connections.get(key) === socket.id) connections.delete(key);
              return;
            }
            const member = [...state.players, ...state.audience]
              .find(item => item.username.toLowerCase() === key);
            if (!member || member.connectionLeaseId !== socket.id) {
              if (connections.get(key) === socket.id) connections.delete(key);
              return;
            }
            member.connected = false;
            member.reconnectDeadline = Date.now() + RECONNECT_WINDOW_MS;
            delete member.connectionLeaseId;
            delete member.leaseExpiresAt;
            const previousCommand = activeCommand;
            activeCommand = operation;
            try {
              await publish({ ok: true, reconnectDeadline: member.reconnectDeadline });
              connections.delete(key);
              scheduleDisconnectExpiry(member);
              return;
            } catch (error) {
              if (error.statusCode !== 409 || attempt === 2) throw error;
            } finally {
              activeCommand = previousCommand;
            }
          }
          return;
        }
        connections.delete(key);
        const member = [...state.players, ...state.audience]
          .find(item => item.username.toLowerCase() === key);
        if (!member) return;
        member.connected = false;
        member.reconnectDeadline = Date.now() + RECONNECT_WINDOW_MS;
        scheduleDisconnectExpiry(member);
        await publish();
      };
      const disconnect = roomCode
        ? commandQueue.catch(() => {}).then(persistDisconnect)
        : persistDisconnect();
      commandQueue = roomCode ? disconnect.catch(() => {}) : commandQueue;
      disconnect.catch(error => console.error('Could not persist disconnect state:', error.statusCode || 'storage error'));
    };
    onGame(socket, 'disconnect', disconnect);
    socket.emit('game:state', { promptShortage: state.promptShortage, promptNotice: state.promptNotice, phase: state.phase, round: state.round, admin: state.admin, players: state.players.map(p => p.username), audience: state.audience.map(p => p.username), scores: visibleScores(state) });
    return () => {
      disconnect();
      clearInterval(leaseTimer);
      for (const [event, listener] of listeners) socket.off(event, listener);
      socketListeners.delete(socket);
    };
  });

  if (state.pendingScorePersistence) {
    commandQueue = commandQueue.then(() => completePendingScorePersistence()).catch(error => {
      console.error('Could not resume final score persistence:', error.statusCode || 'storage error');
      return scheduleScorePersistenceRetry();
    });
  }
  if (state.pendingRoundPreparation) {
    advancing = true;
    startRoundPreparationWorker(state.pendingRoundPreparation.operation.id);
  }
}

function attachRoomGames(io, { sessions, rooms }) {
  const games = new Map();
  const cleanupTimer = setInterval(async () => {
    for (const [roomId, game] of games) {
      try {
        const room = await rooms.findByCode(game.code);
        if (!room || room.closedAt) games.delete(roomId);
      } catch (error) {
        console.error('Could not check room engine cache:', error.statusCode || 'storage error');
      }
    }
  }, 10 * 60 * 1000);
  cleanupTimer.unref?.();

  async function gameFor(room) {
    const roomId = room.roomId;
    if (games.has(roomId)) return games.get(roomId).creation;
    const creation = createRoomGame(room);
    games.set(roomId, { code: room.code, creation });
    try { return await creation; }
    catch (error) { games.delete(roomId); throw error; }
  }

  async function createRoomGame(room) {
    const roomId = room.roomId;
    const scopedIo = new EventEmitter();
    scopedIo.sockets = io.sockets;
    scopedIo.emit = (event, ...values) => io.to(roomId).emit(event, ...values);
    scopedIo.to = socketId => io.to(socketId);
    scopedIo.disconnectSocket = socketId => io.to(socketId).disconnectSockets(true);
    scopedIo.of = () => ({
      on() {},
      emit: (event, ...values) => io.of('/display').to(roomId).emit(event, ...values),
    });
    const connectListeners = [];
    scopedIo.on = (event, listener) => {
      if (event === 'connection') connectListeners.push(listener);
      else EventEmitter.prototype.on.call(scopedIo, event, listener);
      return scopedIo;
    };
    const initialState = await rooms.loadGameState(room.code);
    attachGame(scopedIo, { sessions, roomCode: room.roomId, initialState,
      saveState: (key, state, etag) => rooms.saveGameState(room.code, state, etag),
      loadState: () => rooms.loadGameState(room.code),
      renewLease: (_key, playerId, socketId) => rooms.renewMemberLease(room.code, playerId, socketId),
      claimPendingScorePersistence: (_key, workerId) =>
        rooms.claimPendingScorePersistence(room.code, workerId),
      loadOwnedPendingScorePersistence: (_key, workerId, operationId) =>
        rooms.loadOwnedPendingScorePersistence(room.code, workerId, operationId),
      claimPendingRoundPreparation: (_key, workerId) =>
        rooms.claimPendingRoundPreparation(room.code, workerId),
      loadOwnedPendingRoundPreparation: (_key, workerId, operationId) =>
        rooms.loadOwnedPendingRoundPreparation(room.code, workerId, operationId),
    });
    return { connect: socket => connectListeners.map(listener => listener(socket)) };
  }

  io.on('connection', socket => {
    let joinedGame;
    let joinQueue = Promise.resolve();
    socket.on('auth:login', (_credentials, acknowledge) => {
      if (typeof acknowledge !== 'function') return;
      if (!socket.data.session) return acknowledge(failure('Log in again.', 401));
      acknowledge({ ok: true, player: { username: socket.data.session.username } });
    });
    socket.on('game:room:join', (payload = {}, acknowledge) => {
      joinQueue = joinQueue.catch(() => {}).then(() => joinRoom(payload, acknowledge));
    });
    async function joinRoom(payload, acknowledge) {
      if (typeof acknowledge !== 'function') return;
      if (!socket.data.session) return acknowledge(failure('Log in again.', 401));
      try {
        const code = typeof payload.code === 'string' ? payload.code.toUpperCase() : '';
        const operation = createGameOperation(socket.data.session.playerId,
          `room:socket-join:${code}`, payload.idempotencyKey, { code });
        const snapshot = await rooms.loadGameState(code);
        const priorParticipant = [...(snapshot?.state?.players || []), ...(snapshot?.state?.audience || [])]
          .find(member => member.username.toLowerCase() === socket.data.session.username.toLowerCase());
        if (priorParticipant?.connected && priorParticipant.leaseExpiresAt <= Date.now()) {
          return acknowledge({ ok: false, statusCode: 410, message: 'The connection lease has expired.' });
        }
        if (priorParticipant && !priorParticipant.connected &&
            (!priorParticipant.reconnectDeadline || priorParticipant.reconnectDeadline <= Date.now())) {
          return acknowledge({ ok: false, statusCode: 410, message: 'The five-minute reconnect window has expired.' });
        }
        const { room, member, status } = await rooms.join(code, socket.data.session, operation);
        const game = await gameFor(room);
        if (joinedGame?.roomId !== room.roomId) {
          if (joinedGame) {
            const previousGame = joinedGame;
            previousGame.detach.forEach(detach => detach());
            joinedGame = undefined;
            await socket.leave(previousGame.roomId);
            delete socket.data.username;
            delete socket.data.role;
            socket.data.quit = false;
          }
          await socket.join(room.roomId);
          socket.data.roomCode = room.code;
          socket.data.roomId = room.roomId;
          joinedGame = { roomId: room.roomId, detach: game.connect(socket) };
        }
        const login = socket.listeners('auth:login').at(-1);
        login?.({ idempotencyKey: payload.idempotencyKey }, result => acknowledge({ ...result, roomCode: room.code,
          membershipStatus: status, role: member.role }));
        if (!login) acknowledge({ ok: false, statusCode: 500, message: 'Room game could not start.' });
      } catch (error) {
        acknowledge(failure(error));
      }
    }
  });
  io.of('/display')?.on('connection', socket => {
    let joinQueue = Promise.resolve();
    socket.on('display:room:join', (payload = {}, acknowledge) => {
      joinQueue = joinQueue.catch(() => {}).then(() => joinDisplayRoom(payload, acknowledge));
    });
    async function joinDisplayRoom(payload, acknowledge) {
      try {
        const room = await rooms.findByCode(payload.code);
        if (!room) return acknowledge?.({ ok: false, message: 'Room not found.' });
        if (socket.data.roomId && socket.data.roomId !== room.roomId) await socket.leave(socket.data.roomId);
        await socket.join(room.roomId);
        socket.data.roomId = room.roomId;
        const snapshot = await rooms.loadGameState(room.code);
        const state = restoreGameState(snapshot?.state);
        socket.emit('display:state', buildDisplayState(state));
        acknowledge?.({ ok: true, code: room.code });
      } catch {
        acknowledge?.({ ok: false, message: 'Could not load that room.' });
      }
    }
  });
}

function serializeGameState(state) {
  return { ...state, usedPrompts: [...state.usedPrompts] };
}

function restoreGameState(state) {
  if (!state) return createGameState();
  return { ...state, usedPrompts: new Set(state.usedPrompts || []) };
}


function publicPrompt(prompt, phase) {
  const showVotes = phase === 'results';
  return { id: prompt.id, text: prompt.text, answerers: prompt.answerers, answers: prompt.answerers.map(username => ({ id: username, username, text: prompt.answers[username] || '', ...(showVotes && { votes: Object.values(prompt.votes).filter(answerer => answerer === username).length }) })), ...(showVotes && { votes: Object.keys(prompt.votes).length }) };
}


function isAdmin(socket, state) { return socket.data.username && socket.data.username === state.admin; }
function sameConnectedRoster(left, right) {
  const usernames = state => state.players
    .filter(player => player.connected !== false)
    .map(player => player.username.toLowerCase())
    .sort();
  return JSON.stringify(usernames(left)) === JSON.stringify(usernames(right));
}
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



async function persistFinalScores(scores, gameId = 'legacy-game') {
  const failures = [];
  for (const [username, score] of Object.entries(scores)) {
    try {
      const idempotencyKey = createHash('sha256').update(`${gameId}:${username.toLowerCase()}`).digest('hex');
      const result = await playerService.updateScore(username, score, idempotencyKey);
      if (!result.ok) failures.push(username);
    } catch { failures.push(username); }
  }
  if (failures.length) throw new Error('Final scores could not be saved for: ' + failures.join(', '));
}
