'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const attachGame = require('../server/main');
const { createRoomService } = require('../server/src/modules/room-service');
const { createGameOperation } = require('../server/src/modules/idempotency');
const { addMember, createGameState } = require('../server/src/game/game-state');
const promptService = require('../server/src/modules/prompt-service');
const playerService = require('../server/src/modules/player-service');
const aiPromptService = require('../server/src/modules/ai-prompt-service');

function createContainer() {
  const room = { id: 'ABC234', code: 'ABC234', state: {}, gameState: { phase: 'lobby' }, _etag: 'version-1' };
  return {
    room,
    item(id, partition) {
      assert.equal(id, room.id);
      assert.equal(partition, room.code);
      return {
        async read() { return { resource: structuredClone(room) }; },
        async replace(value, options) {
          if (options?.ifMatch !== room._etag) throw Object.assign(new Error('Precondition failed'), { code: 412 });
          Object.assign(room, structuredClone(value), { _etag: 'version-2' });
          return { resource: structuredClone(room) };
        },
      };
    },
  };
}

function createRoomCollection(partitionKeyPath = '/code') {
  const rooms = new Map();
  return {
    rooms,
    items: {
      async create(room) {
        if (rooms.has(room.code)) throw Object.assign(new Error('Conflict'), { code: 409 });
        room._etag = 'version-1';
        rooms.set(room.code, structuredClone(room));
        return { resource: structuredClone(room) };
      },
      query(query) {
        return {
          async fetchAll() {
            const codeParameter = query.parameters.find(parameter => parameter.name === '@code');
            if (codeParameter) {
              return { resources: [...rooms.values()]
                .filter(room => room.code === codeParameter.value).slice(0, 1)
                .map(room => structuredClone(room)) };
            }
            const now = query.parameters.find(parameter => parameter.name === '@now').value;
            const emptyBefore = query.parameters.find(parameter => parameter.name === '@emptyBefore').value;
            const resources = [...rooms.values()].filter(room => {
              const members = [...(room.state.players || []), ...(room.state.audience || [])];
              const gameMembers = [...(room.gameState?.players || []), ...(room.gameState?.audience || [])];
              return [...members, ...gameMembers].some(member => member.connected
                ? member.leaseExpiresAt <= now : member.reconnectDeadline <= now) ||
                (!room.closedAt && room.createdAt <= emptyBefore && members.length === 0);
            }).map(room => ({ code: room.code }));
            return { resources };
          },
        };
      },
    },
    item(id, partition) {
      const room = rooms.get(id);
      assert.equal(partition, room?.[partitionKeyPath.slice(1)] || id);
      return {
        async read() {
          const room = rooms.get(id);
          if (!room) throw Object.assign(new Error('Not found'), { code: 404 });
          return { resource: structuredClone(room) };
        },
        async replace(room, options) {
          const existing = rooms.get(id);
          if (options?.ifMatch !== existing._etag) throw Object.assign(new Error('Conflict'), { code: 412 });
          room._etag = `version-${Number(existing._etag.split('-')[1]) + 1}`;
          rooms.set(id, structuredClone(room));
          return { resource: structuredClone(room) };
        },
      };
    },
  };
}

test('a newly created room accepts its first socket join and publishes the lobby', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ playerId: 'player-1', username: 'Alice' });
  const io = new EventEmitter();
  const socket = new EventEmitter();
  socket.id = 'socket-1';
  socket.data = { session: { playerId: 'player-1', username: 'Alice' } };
  socket.join = async () => {};
  io.sockets = { sockets: new Map([[socket.id, socket]]) };
  io.to = () => ({ emit() {}, disconnectSockets() {} });
  io.of = () => ({ on() {}, to: () => ({ emit() {} }) });

  attachGame(io, { sessions: {}, rooms });
  io.emit('connection', socket);
  const lobby = [];
  socket.on('game:state', state => lobby.push(state));
  const result = await new Promise(resolve => socket.emit('game:room:join',
    { code: room.code, idempotencyKey: 'first-room-join-001' }, resolve));

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.roomCode, room.code);
  assert.deepEqual(lobby.at(-1).players, ['Alice']);
  assert.equal(lobby.at(-1).phase, 'lobby');
  assert.deepEqual((await rooms.loadGameState(room.code)).state.players.map(player => player.username), ['Alice']);
});

test('socket join retries keep one handler and switching rooms removes old subscriptions', async () => {
  const rooms = createRoomService(createRoomCollection());
  const firstRoom = await rooms.create({ playerId: 'player-1', username: 'Alice' });
  const secondRoom = await rooms.create({ playerId: 'player-1', username: 'Alice' });
  const io = new EventEmitter();
  const display = new EventEmitter();
  io.sockets = { sockets: new Map() };
  io.to = () => ({ emit() {}, disconnectSockets() {} });
  io.of = () => ({ on: display.on.bind(display), to: () => ({ emit() {} }) });
  const socket = new EventEmitter();
  socket.id = 'player-socket';
  socket.data = { session: { playerId: 'player-1', username: 'Alice' } };
  const joinedRooms = new Set();
  socket.join = async roomId => joinedRooms.add(roomId);
  socket.leave = async roomId => joinedRooms.delete(roomId);
  io.sockets.sockets.set(socket.id, socket);
  attachGame(io, { sessions: {}, rooms });
  io.emit('connection', socket);
  const join = (code, key) => new Promise(resolve => socket.emit('game:room:join',
    { code, idempotencyKey: key }, resolve));

  assert.equal((await join(firstRoom.code, 'join-first-room-001')).ok, true);
  assert.equal((await join(firstRoom.code, 'join-first-room-001')).ok, true);
  assert.equal(socket.listenerCount('answer:submit'), 1);
  assert.equal((await join(secondRoom.code, 'join-second-room-001')).ok, true);
  assert.equal(socket.listenerCount('answer:submit'), 1);
  assert.deepEqual([...joinedRooms], [secondRoom.roomId]);

  const displaySocket = new EventEmitter();
  displaySocket.data = {};
  const displayRooms = new Set();
  displaySocket.join = async roomId => displayRooms.add(roomId);
  displaySocket.leave = async roomId => displayRooms.delete(roomId);
  display.emit('connection', displaySocket);
  const joinDisplay = code => new Promise(resolve => displaySocket.emit('display:room:join', { code }, resolve));
  assert.equal((await joinDisplay(firstRoom.code)).ok, true);
  assert.equal((await joinDisplay(secondRoom.code)).ok, true);
  assert.deepEqual([...displayRooms], [secondRoom.roomId]);
});

test('concurrent first joins share one room engine load', async () => {
  const io = new EventEmitter();
  io.sockets = { sockets: new Map() };
  io.to = () => ({ emit() {}, disconnectSockets() {} });
  io.of = () => ({ on() {}, to: () => ({ emit() {} }) });
  let storedState = createGameState();
  let etag = 'version-1';
  let loads = 0;
  let releaseEngineLoad;
  const engineLoad = new Promise(resolve => { releaseEngineLoad = resolve; });
  const room = { code: 'ABC234', roomId: 'room-1' };
  const rooms = {
    async loadGameState() {
      if (++loads === 3) await engineLoad;
      return { state: structuredClone(storedState), etag };
    },
    async join(_code, identity) {
      return { room, member: { role: 'player', username: identity.username }, status: 'PLAYER_ADDED' };
    },
    async saveGameState(_code, state) {
      storedState = structuredClone(state);
      etag = `version-${Number(etag.split('-')[1]) + 1}`;
      return { etag };
    },
  };
  attachGame(io, { sessions: {}, rooms });
  const joins = ['Alice', 'Bobby'].map((username, index) => {
    const socket = new EventEmitter();
    socket.id = `socket-${index}`;
    socket.data = { session: { playerId: `player-${index}`, username } };
    socket.join = async () => {};
    io.sockets.sockets.set(socket.id, socket);
    io.emit('connection', socket);
    return new Promise(resolve => socket.emit('game:room:join',
      { code: room.code, idempotencyKey: `concurrent-join-key-${index}` }, resolve));
  });
  await new Promise(resolve => setImmediate(resolve));
  releaseEngineLoad();
  assert.ok((await Promise.all(joins)).every(result => result.ok));
  assert.equal(loads, 5);
});

test('room snapshots carry the ETag used for the next conditional save', async () => {
  const container = createContainer();
  const rooms = createRoomService(container);

  const snapshot = await rooms.loadGameState('ABC234');
  const saved = await rooms.saveGameState('ABC234', { phase: 'answers' }, snapshot.etag);

  assert.deepEqual(snapshot.state, { phase: 'lobby' });
  assert.equal(snapshot.etag, 'version-1');
  assert.equal(saved.etag, 'version-2');
  assert.deepEqual(container.room.gameState, { phase: 'answers' });
});

test('an aged room finishes its current game, then closes for one day', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ id: 'host-session' });
  const stored = container.rooms.get(room.code);
  stored.createdAt = Date.now() - 24 * 60 * 60 * 1000 - 1;
  stored.lastGameActionAt = Date.now();
  stored.state.players = [{ id: 'host-session', username: 'Alice', connected: true }];
  stored.gameState = { phase: 'answers', players: [{ id: 'host-session', username: 'Alice', connected: true }], audience: [] };

  assert.equal((await rooms.loadGameState(room.code)).state.roomReadyForNewGame, false);
  await rooms.expireReservations(room.code);
  assert.equal(container.rooms.get(room.code).closedAt, undefined);

  container.rooms.get(room.code).gameState.phase = 'game-over';
  await rooms.expireReservations(room.code);
  assert.equal(container.rooms.get(room.code).ttl, 24 * 60 * 60);
  await assert.rejects(rooms.join(room.code, { id: 'new-player', username: 'Bobby' }),
    { statusCode: 410 });
});

test('pending score work has one ETag-protected worker lease and expired workers are fenced', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ id: 'host-session' });
  const storedRoom = container.rooms.get(room.code);
  storedRoom.gameState = {
    phase: 'finished',
    pendingScorePersistence: { operation: { id: 'score-operation-1' }, scores: { Alice: 100 } },
  };

  const firstClaim = await rooms.claimPendingScorePersistence(room.code, 'worker-1', 1000);
  const secondClaim = await rooms.claimPendingScorePersistence(room.code, 'worker-2', 2000);
  const expiredWorkerSnapshot = await rooms.loadOwnedPendingScorePersistence(
    room.code, 'worker-1', 'score-operation-1', firstClaim.state.pendingScorePersistence.lease.expiresAt + 1,
  );
  const replacementClaim = await rooms.claimPendingScorePersistence(
    room.code, 'worker-2', firstClaim.state.pendingScorePersistence.lease.expiresAt + 1,
  );
  const currentWorkerSnapshot = await rooms.loadOwnedPendingScorePersistence(
    room.code, 'worker-2', 'score-operation-1', firstClaim.state.pendingScorePersistence.lease.expiresAt + 2,
  );

  assert.ok(firstClaim.etag);
  assert.equal(secondClaim, undefined);
  assert.equal(expiredWorkerSnapshot, undefined);
  assert.equal(replacementClaim.state.pendingScorePersistence.lease.workerId, 'worker-2');
  assert.equal(currentWorkerSnapshot.state.pendingScorePersistence.scores.Alice, 100);
  assert.equal(currentWorkerSnapshot.etag, replacementClaim.etag);
});

test('pending round preparation has one ETag-protected worker lease and expired workers are fenced', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ id: 'host-session' });
  const storedRoom = container.rooms.get(room.code);
  storedRoom.gameState = {
    phase: 'lobby',
    pendingRoundPreparation: {
      operation: { id: 'round-operation-1' },
      action: 'generate',
    },
  };

  const firstClaim = await rooms.claimPendingRoundPreparation(room.code, 'worker-1', 1000);
  const secondClaim = await rooms.claimPendingRoundPreparation(room.code, 'worker-2', 2000);
  const expiredWorkerSnapshot = await rooms.loadOwnedPendingRoundPreparation(
    room.code, 'worker-1', 'round-operation-1', firstClaim.state.pendingRoundPreparation.lease.expiresAt + 1,
  );
  const replacementClaim = await rooms.claimPendingRoundPreparation(
    room.code, 'worker-2', firstClaim.state.pendingRoundPreparation.lease.expiresAt + 1,
  );
  const currentWorkerSnapshot = await rooms.loadOwnedPendingRoundPreparation(
    room.code, 'worker-2', 'round-operation-1', firstClaim.state.pendingRoundPreparation.lease.expiresAt + 2,
  );

  assert.ok(firstClaim.etag);
  assert.equal(secondClaim, undefined);
  assert.equal(expiredWorkerSnapshot, undefined);
  assert.equal(replacementClaim.state.pendingRoundPreparation.lease.workerId, 'worker-2');
  assert.equal(currentWorkerSnapshot.etag, replacementClaim.etag);
});

test('room lookups and ETag saves use the immutable room ID partition', async () => {
  const container = createRoomCollection('/roomId');
  const rooms = createRoomService(container, { partitionKeyPath: '/roomId' });
  const room = await rooms.create({ id: 'host-session', playerId: 'player-1' });
  const snapshot = await rooms.loadGameState(room.code);
  const saved = await rooms.saveGameState(room.code, { phase: 'answers' }, snapshot.etag);

  assert.equal(container.rooms.get(room.code).roomId, room.roomId);
  assert.equal(saved.etag, 'version-2');
  assert.deepEqual(container.rooms.get(room.code).gameState, { phase: 'answers' });
});

test('room creation retries with the same operation key return the same room', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const host = { id: 'session-1' };
  const operation = createGameOperation(host.id, 'room:create', 'create-room-key-001', {});

  const first = await rooms.create(host, operation.id);
  const retry = await rooms.create(host, operation.id);

  assert.equal(retry.code, first.code);
  assert.equal(retry.roomId, first.roomId);
  assert.equal(container.rooms.size, 1);
});

test('room creation retries compare the stable player identity to the room host', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const host = { id: 'session-1', playerId: 'player-1' };
  const operation = createGameOperation(host.id, 'room:create', 'create-room-key-0002', {});

  const first = await rooms.create(host, operation.id);
  const retry = await rooms.create(host, operation.id);

  assert.equal(retry.code, first.code);
  assert.equal(retry.roomId, first.roomId);
  assert.equal(container.rooms.size, 1);
});

test('room join receipts return the original result and reject changed input', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ id: 'host-session' });
  const identity = { id: 'player-1', username: 'Alice' };
  const operation = createGameOperation(identity.id, `room:join:${room.code}`, 'join-room-key-001', { code: room.code });

  const first = await rooms.join(room.code, identity, operation);
  const retry = await rooms.join(room.code, identity, operation);

  assert.equal(first.status, 'PLAYER_ADDED');
  assert.equal(retry.status, first.status);
  assert.deepEqual(retry.member, first.member);
  await assert.rejects(
    rooms.join(room.code, identity, { ...operation, requestHash: 'different-input' }),
    error => error.statusCode === 409,
  );
});

test('room membership uses stable player identity across browser sessions', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ id: 'host-session', playerId: 'host-player' });
  await rooms.join(room.code, { id: 'session-a', playerId: 'player-1', username: 'Alice' });

  const reconnect = await rooms.join(room.code, {
    id: 'session-b', playerId: 'player-1', username: 'Alice',
  });

  assert.equal(reconnect.status, 'ALREADY_EXISTS');
  assert.equal(reconnect.room.state.players.length, 1);
  assert.equal(reconnect.room.state.players[0].id, 'player-1');
  assert.equal(reconnect.room.hostId, 'host-player');
});

test('HTTP seat reservations keep their roles when sockets arrive in reverse order', async () => {
  const rooms = createRoomService(createRoomCollection());
  const room = await rooms.create({ id: 'host-session' });
  const identities = Array.from({ length: 9 }, (_, index) => ({
    playerId: `player-${index}`, username: `Player ${index}`,
  }));
  for (const identity of identities) await rooms.join(room.code, identity);
  const io = new EventEmitter();
  io.of = () => new EventEmitter();
  io.sockets = { sockets: new Map() };
  const initialState = await rooms.loadGameState(room.code);
  attachGame(io, {
    sessions: {}, roomCode: room.roomId, initialState,
    loadState: () => rooms.loadGameState(room.code),
    saveState: (_key, state, etag) => rooms.saveGameState(room.code, state, etag),
  });
  const roles = [];
  for (const identity of identities.reverse()) {
    const socket = new EventEmitter();
    socket.id = identity.playerId;
    socket.data = { session: identity };
    io.sockets.sockets.set(socket.id, socket);
    io.emit('connection', socket);
    const result = await new Promise(resolve => socket.emit('auth:login',
      { idempotencyKey: `reserved-seat-${identity.playerId}` }, resolve));
    roles.push(result.role);
  }

  assert.deepEqual(roles, ['audience', ...Array(8).fill('player')]);
  const saved = await rooms.findByCode(room.code);
  assert.equal(saved.state.players.length, 8);
  assert.equal(saved.state.audience.length, 1);
  assert.equal(saved.gameState.players.length, 8);
  assert.equal(saved.gameState.audience.length, 1);
});

test('HTTP recovery updates the game snapshot and rejects the exact expiry time', async () => {
  const rooms = createRoomService(createRoomCollection());
  const room = await rooms.create({ id: 'host-session' });
  const identity = { playerId: 'player-1', username: 'Alice' };
  await rooms.join(room.code, identity);
  const snapshot = await rooms.loadGameState(room.code);
  snapshot.state.players[0].connected = true;
  snapshot.state.players[0].connectionLeaseId = 'old-socket';
  await rooms.saveGameState(room.code, snapshot.state, snapshot.etag);

  await rooms.disconnect(room.code, identity.playerId, 1000);
  let saved = await rooms.findByCode(room.code);
  assert.equal(saved.gameState.players[0].connected, false);
  assert.equal(saved.gameState.players[0].connectionLeaseId, undefined);
  assert.equal(saved.gameState.players[0].reconnectDeadline, 301000);
  await assert.rejects(rooms.reconnect(room.code, identity.playerId, 301000),
    error => error.statusCode === 410);
  await rooms.reconnect(room.code, identity.playerId, 300999);
  saved = await rooms.findByCode(room.code);
  assert.equal(saved.gameState.players[0].connected, true);
  assert.equal(saved.gameState.players[0].reconnectDeadline, undefined);
  assert.equal(saved.gameState.players[0].leaseExpiresAt, 600999);
});

test('an unrenewed connected lease expires after a worker stops', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ id: 'host-session' });
  const identity = { playerId: 'player-1', username: 'Alice' };
  await rooms.join(room.code, identity);
  const snapshot = await rooms.loadGameState(room.code);
  snapshot.state.players[0].connected = true;
  snapshot.state.players[0].connectionLeaseId = 'socket-1';
  snapshot.state.players[0].leaseExpiresAt = 1000;
  await rooms.saveGameState(room.code, snapshot.state, snapshot.etag);

  assert.equal(await rooms.renewMemberLease(room.code, identity.playerId, 'socket-1', 900), true);
  assert.equal(await rooms.renewMemberLease(room.code, identity.playerId, 'replaced-socket', 950), false);
  await rooms.expireAllReservations(300899);
  assert.equal((await rooms.findByCode(room.code)).state.players.length, 1);
  await rooms.expireAllReservations(300900);
  const expired = await rooms.findByCode(room.code);
  assert.equal(expired.state.players.length, 0);
  assert.equal(expired.gameState.players.length, 0);
  assert.equal(expired.closedAt, 300900);
});

test('the persisted room phase sends late joins to the audience', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ id: 'host-session' });
  await rooms.join(room.code, { id: 'player-1', username: 'Alice' });
  const snapshot = await rooms.loadGameState(room.code);
  await rooms.saveGameState(room.code, {
    phase: 'answers', players: [{ id: 'player-1', username: 'Alice', connected: true }], audience: [],
  }, snapshot.etag);

  const lateJoin = await rooms.join(room.code, { id: 'player-2', username: 'Bob' });

  assert.equal(lateJoin.member.role, 'audience');
  assert.equal(lateJoin.room.state.phase, 'answers');
  assert.equal(lateJoin.room.state.players.length, 1);
  assert.equal(lateJoin.room.state.audience.length, 1);
});

test('snapshot synchronization preserves a member waiting to claim the socket lease', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ id: 'host-session' });
  await rooms.join(room.code, { id: 'player-1', username: 'Alice' });
  let snapshot = await rooms.loadGameState(room.code);
  await rooms.saveGameState(room.code, {
    phase: 'lobby', players: [{ id: 'player-1', username: 'Alice', connected: true }], audience: [],
  }, snapshot.etag);
  await rooms.join(room.code, { id: 'player-2', username: 'Bob' });
  snapshot = await rooms.loadGameState(room.code);
  await rooms.saveGameState(room.code, {
    phase: 'lobby', players: [{ id: 'player-1', username: 'Alice', connected: true }], audience: [],
  }, snapshot.etag);

  const updatedRoom = await rooms.findByCode(room.code);

  assert.deepEqual(updatedRoom.state.players.map(member => member.username), ['Alice', 'Bob']);
  assert.equal(updatedRoom.state.players[1].connected, false);
  assert.ok(updatedRoom.state.players[1].reconnectDeadline > Date.now());
});

test('reconnect receipts replay without changing the saved five-minute deadline', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ id: 'host-session' });
  const identity = { playerId: 'player-1', username: 'Alice' };
  await rooms.join(room.code, identity);
  const disconnect = createGameOperation(identity.playerId, `room:disconnect:${room.code}`,
    'disconnect-operation-0001', { code: room.code });
  const firstDisconnect = await rooms.disconnect(room.code, identity.playerId, 1000, disconnect);
  const replayedDisconnect = await rooms.disconnect(room.code, identity.playerId, 5000, disconnect);

  assert.equal(firstDisconnect.member.reconnectDeadline, 301000);
  assert.equal(replayedDisconnect.member.reconnectDeadline, 301000);
  assert.equal(container.rooms.get(room.code).membershipOperations[disconnect.id].result.reconnectDeadline, 301000);

  const reconnect = createGameOperation(identity.playerId, `room:reconnect:${room.code}`,
    'reconnect-operation-0001', { code: room.code });
  const firstReconnect = await rooms.reconnect(room.code, identity.playerId, 2000, reconnect);
  assert.equal(firstReconnect.member.connected, true);
  assert.equal(firstReconnect.member.reconnectDeadline, undefined);
  const conflictingReconnect = createGameOperation(identity.playerId, `room:reconnect:${room.code}`,
    'reconnect-operation-0002', { code: room.code });
  await assert.rejects(
    rooms.reconnect(room.code, identity.playerId, 302000, conflictingReconnect),
    error => error.statusCode === 410,
  );
});

test('periodic room cleanup commits expired disconnects with host transfer and room closure', async () => {
  const container = createRoomCollection();
  const rooms = createRoomService(container);
  const room = await rooms.create({ id: 'host-session' });
  const identity = { playerId: 'player-1', username: 'Alice' };
  await rooms.join(room.code, identity);
  const snapshot = await rooms.loadGameState(room.code);
  await rooms.saveGameState(room.code, {
    phase: 'answers', admin: 'Alice', players: [{
      id: 'player-1', username: 'Alice', connected: false, reconnectDeadline: 301000,
    }], audience: [], scores: { Alice: 0 },
  }, snapshot.etag);

  const cleanup = await rooms.expireAllReservations(302000);
  const updatedRoom = await rooms.findByCode(room.code);

  assert.equal(cleanup.length, 1);
  assert.equal(updatedRoom.state.phase, 'answers');
  assert.deepEqual(updatedRoom.state.players, []);
  assert.equal(updatedRoom.gameState.players[0].inactive, true);
  assert.equal(updatedRoom.gameState.players[0].reconnectDeadline, undefined);
  assert.equal(updatedRoom.gameState.admin, null);
  assert.equal(updatedRoom.closedAt, 302000);
  assert.equal(updatedRoom.ttl, 24 * 60 * 60);
});

test('an authenticated user can reach the room welcome screen before selecting a room', async () => {
  const io = new EventEmitter();
  io.of = () => new EventEmitter();
  io.sockets = { sockets: new Map() };
  attachGame(io, { sessions: {}, rooms: {} });
  const socket = new EventEmitter();
  socket.data = { session: { id: 'session-1', playerId: 'player-1', username: 'Alice' } };
  io.emit('connection', socket);

  const result = await new Promise(resolve => socket.listeners('auth:login')[0]({}, resolve));

  assert.deepEqual(result, { ok: true, player: { username: 'Alice' } });
});

test('room snapshots reject stale ETags instead of overwriting newer state', async () => {
  const container = createContainer();
  const rooms = createRoomService(container);
  const staleSnapshot = await rooms.loadGameState('ABC234');
  container.room.gameState = { phase: 'voting' };
  container.room._etag = 'version-2';

  await assert.rejects(
    rooms.saveGameState('ABC234', { phase: 'answers' }, staleSnapshot.etag),
    error => error.statusCode === 409,
  );
  assert.deepEqual(container.room.gameState, { phase: 'voting' });
});

test('a failed room save cannot replay an uncommitted answer as success', async () => {
  const io = new EventEmitter();
  io.of = () => new EventEmitter();
  io.sockets = { sockets: new Map() };
  let storedState = createGameState();
  let etag = 'version-1';
  let failNextSave = false;
  attachGame(io, {
    sessions: {}, roomCode: 'room-1', initialState: { state: storedState, etag },
    loadState: async () => ({ state: structuredClone(storedState), etag }),
    saveState: async (_code, nextState, expectedEtag) => {
      assert.equal(expectedEtag, etag);
      if (failNextSave) {
        failNextSave = false;
        throw Object.assign(new Error('Storage unavailable'), { statusCode: 503 });
      }
      storedState = structuredClone(nextState);
      etag = `version-${Number(etag.split('-')[1]) + 1}`;
      return { etag };
    },
  });
  const socket = new EventEmitter();
  socket.id = 'socket-1';
  socket.data = { session: { playerId: 'player-1', username: 'Alice' } };
  io.sockets.sockets.set(socket.id, socket);
  io.emit('connection', socket);
  await new Promise(resolve => socket.emit('auth:login', { idempotencyKey: 'answer-test-login-001' }, resolve));
  storedState.phase = 'answers';
  storedState.prompts = [{ id: 'prompt-1', answerers: ['Alice'], answers: {}, votes: {} }];
  etag = 'version-3';
  failNextSave = true;
  const answer = { promptId: 'prompt-1', text: 'An answer', idempotencyKey: 'answer-retry-key-001' };
  const first = await new Promise(resolve => socket.emit('answer:submit', answer, resolve));
  assert.equal(first.statusCode, 503);
  assert.equal(storedState.prompts[0].answers.Alice, undefined);

  const retry = await new Promise(resolve => socket.emit('answer:submit', answer, resolve));
  assert.equal(retry.ok, true);
  assert.equal(storedState.prompts[0].answers.Alice, 'An answer');
});

test('private prompts reach a member on another worker through the socket room', async () => {
  const io = new EventEmitter();
  io.of = () => new EventEmitter();
  const localSocket = new EventEmitter();
  localSocket.id = 'local-socket';
  localSocket.data = { session: { playerId: 'local-player', username: 'Alice' } };
  io.sockets = { sockets: new Map([[localSocket.id, localSocket]]) };
  const remoteEvents = [];
  io.to = socketId => ({ emit(event, value) {
    if (socketId === 'remote-socket') remoteEvents.push({ event, value });
  } });
  const state = createGameState();
  state.phase = 'answers';
  state.players = [{ id: 'remote-player', username: 'Bobby', role: 'player',
    connected: true, connectionLeaseId: 'remote-socket' }];
  state.prompts = [{ id: 'prompt-1', text: 'Secret prompt', answerers: ['Bobby'], answers: {}, votes: {} }];
  attachGame(io, {
    sessions: {}, roomCode: 'room-1', initialState: { state, etag: 'version-1' },
    saveState: async () => ({ etag: 'version-2' }),
  });
  io.emit('connection', localSocket);
  await new Promise(resolve => localSocket.emit('auth:login',
    { idempotencyKey: 'remote-prompt-login-001' }, resolve));

  assert.deepEqual(remoteEvents.at(-1), { event: 'game:private', value: {
    username: 'Bobby', hasVoted: false, role: 'player',
    prompts: [{ id: 'prompt-1', text: 'Secret prompt' }],
  } });
  state.players[0].connectionLeaseId = 'replacement-socket';
  await new Promise(resolve => localSocket.emit('auth:login',
    { idempotencyKey: 'remote-prompt-login-002' }, resolve));
  assert.equal(remoteEvents.length, 1);
});

test('concurrent room joins allocate eight seats and send the ninth member to the audience', async () => {
  const container = createContainer();
  container.room.state = { phase: 'lobby', players: [], audience: [] };
  container.item = function item(id, partition) {
    assert.equal(id, this.room.id);
    assert.equal(partition, this.room.code);
    return {
      async read() { return { resource: structuredClone(thisContainer.room) }; },
      async replace(value, options) {
        if (options?.ifMatch !== thisContainer.room._etag) throw Object.assign(new Error('Precondition failed'), { code: 412 });
        Object.assign(thisContainer.room, structuredClone(value), { _etag: `version-${Number(thisContainer.room._etag.split('-')[1]) + 1}` });
        return { resource: structuredClone(thisContainer.room) };
      },
    };
  };
  const thisContainer = container;
  const rooms = createRoomService(container);

  const results = await Promise.all(Array.from({ length: 9 }, (_, index) => rooms.join('ABC234', {
    id: `player-${index}`, username: `Player ${index}`,
  })));

  assert.equal(results.filter(result => result.member.role === 'player').length, 8);
  assert.equal(results.filter(result => result.member.role === 'audience').length, 1);
  assert.equal(container.room.state.players.length, 8);
  assert.equal(container.room.state.audience.length, 1);
});

test('a room ETag conflict broadcasts the refreshed snapshot before rejecting the command', async () => {
  const io = new EventEmitter();
  const display = new EventEmitter();
  const socketMap = new Map();
  io.of = () => display;
  io.sockets = { sockets: socketMap };
  let publishedState;
  io.on('game:state', state => { publishedState = state; });
  const authoritativeState = createGameState();
  authoritativeState.phase = 'scores';
  attachGame(io, {
    sessions: {}, roomCode: 'room-1', initialState: { state: createGameState(), etag: 'old' },
    saveState: async () => { throw Object.assign(new Error('Conflict'), { statusCode: 409 }); },
    loadState: async () => ({ state: authoritativeState, etag: 'current' }),
  });
  const socket = new EventEmitter();
  socket.id = 'socket-1';
  socket.data = { session: { playerId: 'player-1', username: 'Alice' } };
  socket.use = () => {};
  socketMap.set(socket.id, socket);
  io.emit('connection', socket);
  const login = socket.listeners('auth:login')[0];

  const result = await new Promise(resolve => login({ idempotencyKey: 'conflict-login-0001' }, resolve));

  assert.equal(result.statusCode, 409);
  assert.equal(publishedState.phase, 'scores');
});

test('room commands refresh their snapshot before validating against an older local copy', async context => {
  const io = new EventEmitter();
  io.of = () => new EventEmitter();
  io.sockets = { sockets: new Map() };
  const latestState = createGameState();
  addMember(latestState, { username: 'Alice', connected: true });
  context.mock.method(promptService, 'submitPrompt', async () => ({ ok: true, statusCode: 200 }));
  let savedState;
  let storedState = latestState;
  let etag = 'new-etag';
  attachGame(io, {
    sessions: {}, roomCode: 'room-1', initialState: { state: createGameState(), etag: 'old-etag' },
    loadState: async () => ({ state: storedState, etag }),
    saveState: async (_code, state, expectedEtag) => {
      assert.equal(expectedEtag, etag);
      storedState = structuredClone(state);
      savedState = storedState;
      etag = 'saved-etag';
      return { etag };
    },
  });
  const socket = new EventEmitter();
  socket.id = 'socket-1';
  socket.data = { username: 'Alice', session: { playerId: 'player-1', username: 'Alice' } };
  socket.use = () => {};
  io.emit('connection', socket);
  const loginResult = await new Promise(resolve => socket.listeners('auth:login')[0](
    { idempotencyKey: 'latest-login-0001' }, resolve,
  ));
  assert.equal(loginResult.ok, true, JSON.stringify(loginResult));
  assert.equal(savedState.players[0].connectionLeaseId, socket.id);

  const result = await new Promise(resolve => socket.listeners('prompt:submit')[0](
    { text: 'A prompt submitted against the latest room snapshot.', tags: [], idempotencyKey: 'prompt-latest-0001' }, resolve,
  ));

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(savedState.players[0].submitted, true);
});

test('a second instance lease fences the first instance socket from room commands', async () => {
  let storedState = createGameState();
  let etag = 'version-1';
  let saveCount = 0;
  const initialState = { state: structuredClone(storedState), etag };

  function createInstance() {
    const io = new EventEmitter();
    io.of = () => new EventEmitter();
    io.sockets = { sockets: new Map() };
    attachGame(io, {
      sessions: {}, roomCode: 'room-1', initialState,
      loadState: async () => ({ state: structuredClone(storedState), etag }),
      saveState: async (_code, state, expectedEtag) => {
        if (expectedEtag !== etag) throw Object.assign(new Error('Conflict'), { statusCode: 409 });
        storedState = structuredClone(state);
        etag = `version-${Number(etag.split('-')[1]) + 1}`;
        saveCount += 1;
        return { etag };
      },
    });
    return io;
  }

  function connect(io, socketId) {
    const socket = new EventEmitter();
    socket.id = socketId;
    socket.data = { session: { id: 'session-1', playerId: 'player-1', username: 'Alice' } };
    socket.use = () => {};
    io.sockets.sockets.set(socketId, socket);
    io.emit('connection', socket);
    return socket;
  }

  const firstInstance = createInstance();
  const firstSocket = connect(firstInstance, 'socket-first');
  const firstLogin = await new Promise(resolve => firstSocket.listeners('auth:login')[0](
    { idempotencyKey: 'first-instance-login-0001' }, resolve,
  ));
  assert.equal(firstLogin.ok, true);

  const secondInstance = createInstance();
  const secondSocket = connect(secondInstance, 'socket-second');
  const secondLogin = await new Promise(resolve => secondSocket.listeners('auth:login')[0](
    { idempotencyKey: 'second-instance-login-001' }, resolve,
  ));
  assert.equal(secondLogin.ok, true);
  assert.equal(storedState.players[0].connectionLeaseId, 'socket-second');
  firstSocket.emit('disconnect');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(storedState.players[0].connected, true);
  assert.equal(storedState.players[0].connectionLeaseId, 'socket-second');
  assert.equal(storedState.players[0].reconnectDeadline, undefined);

  const staleCommand = await new Promise(resolve => firstSocket.listeners('answer:submit')[0]({
    promptId: 'prompt-1', text: 'stale answer', idempotencyKey: 'stale-answer-operation-0001',
  }, resolve));

  assert.equal(staleCommand.statusCode, 409);
  assert.match(staleCommand.message, /connection was replaced/i);
  assert.equal(saveCount, 2);
});

test('room disconnects persist one operation receipt and one fixed reconnect deadline', async () => {
  const io = new EventEmitter();
  io.of = () => new EventEmitter();
  io.sockets = { sockets: new Map() };
  let storedState = createGameState();
  let etag = 'version-1';
  attachGame(io, {
    sessions: {}, roomCode: 'room-1', initialState: { state: storedState, etag },
    loadState: async () => ({ state: structuredClone(storedState), etag }),
    saveState: async (_code, state, expectedEtag) => {
      if (expectedEtag !== etag) throw Object.assign(new Error('Conflict'), { statusCode: 409 });
      storedState = structuredClone(state);
      etag = `version-${Number(etag.split('-')[1]) + 1}`;
      return { etag };
    },
  });
  const socket = new EventEmitter();
  socket.id = 'socket-disconnect';
  socket.data = { session: { id: 'session-1', playerId: 'player-1', username: 'Alice' } };
  socket.use = () => {};
  io.sockets.sockets.set(socket.id, socket);
  io.emit('connection', socket);
  const login = await new Promise(resolve => socket.listeners('auth:login')[0](
    { idempotencyKey: 'disconnect-login-operation-1' }, resolve,
  ));
  assert.equal(login.ok, true);

  socket.emit('disconnect');
  await new Promise(resolve => setImmediate(resolve));
  const firstDeadline = storedState.players[0].reconnectDeadline;
  const receiptCount = Object.keys(storedState.operationReceipts).length;
  socket.emit('disconnect');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(storedState.players[0].connected, false);
  assert.ok(firstDeadline > Date.now());
  assert.equal(storedState.players[0].reconnectDeadline, firstDeadline);
  assert.equal(Object.keys(storedState.operationReceipts).length, receiptCount);
  assert.equal(receiptCount, 2);
});

test('a repeated room prompt command returns its stored result without submitting twice', async context => {
  const io = new EventEmitter();
  const display = new EventEmitter();
  const socketMap = new Map();
  io.of = () => display;
  io.sockets = { sockets: socketMap };
  let storedState = createGameState();
  let etag = 'version-1';
  const submit = context.mock.method(promptService, 'submitPrompt', async () => ({
    ok: true, statusCode: 200, message: 'Prompt submitted.',
  }));
  attachGame(io, {
    sessions: {}, roomCode: 'room-1', initialState: { state: storedState, etag },
    saveState: async (_code, state, expectedEtag) => {
      if (expectedEtag !== etag) throw Object.assign(new Error('Conflict'), { statusCode: 409 });
      storedState = structuredClone(state);
      etag = `version-${Number(etag.split('-')[1]) + 1}`;
      return { etag };
    },
    loadState: async () => ({ state: storedState, etag }),
  });
  const socket = new EventEmitter();
  socket.id = 'socket-1';
  socket.data = { session: { id: 'session-1', playerId: 'player-1', username: 'Alice' } };
  socket.use = () => {};
  socketMap.set(socket.id, socket);
  io.emit('connection', socket);

  await new Promise(resolve => socket.listeners('auth:login')[0](
    { idempotencyKey: 'first-login-operation-0001' }, resolve,
  ));
  const submitCommand = socket.listeners('prompt:submit')[0];
  const payload = {
    text: 'A sufficiently long prompt for idempotency.', tags: ['testing'], idempotencyKey: 'operation-key-0001',
  };
  const firstResult = await new Promise(resolve => submitCommand(payload, resolve));

  const restartedIo = new EventEmitter();
  const restartedDisplay = new EventEmitter();
  const restartedSocketMap = new Map();
  restartedIo.of = () => restartedDisplay;
  restartedIo.sockets = { sockets: restartedSocketMap };
  attachGame(restartedIo, {
    sessions: {}, roomCode: 'room-1', initialState: { state: storedState, etag },
    saveState: async (_code, state, expectedEtag) => {
      if (expectedEtag !== etag) throw Object.assign(new Error('Conflict'), { statusCode: 409 });
      storedState = structuredClone(state);
      etag = `version-${Number(etag.split('-')[1]) + 1}`;
      return { etag };
    },
    loadState: async () => ({ state: storedState, etag }),
  });
  const restartedSocket = new EventEmitter();
  restartedSocket.id = 'socket-after-restart';
  restartedSocket.data = { session: { id: 'session-1', playerId: 'player-1', username: 'Alice' } };
  restartedSocket.use = () => {};
  restartedSocketMap.set(restartedSocket.id, restartedSocket);
  restartedIo.emit('connection', restartedSocket);
  await new Promise(resolve => restartedSocket.listeners('auth:login')[0](
    { idempotencyKey: 'restart-login-operation-1' }, resolve,
  ));
  const retryCommand = restartedSocket.listeners('prompt:submit')[0];
  const retryResult = await new Promise(resolve => retryCommand(payload, resolve));
  const changedResult = await new Promise(resolve => retryCommand({
    ...payload, text: 'A changed prompt under the same idempotency key.',
  }, resolve));

  assert.deepEqual(retryResult, firstResult);
  assert.equal(changedResult.statusCode, 409);
  assert.equal(submit.mock.callCount(), 1);
  assert.equal(Object.keys(storedState.operationReceipts).length, 3);
});

test('final score retries resume a durable pending operation without applying scores twice', async context => {
  const io = new EventEmitter();
  const display = new EventEmitter();
  const socketMap = new Map();
  io.of = () => display;
  io.sockets = { sockets: socketMap };
  const initialState = createGameState();
  addMember(initialState, { username: 'Alice', connected: true });
  addMember(initialState, { username: 'Bob', connected: true });
  initialState.phase = 'scores';
  initialState.round = 1;
  let storedState = initialState;
  let etag = 'version-1';
  let aliceAttempts = 0;
  const updateScore = context.mock.method(playerService, 'updateScore', async username => {
    if (username === 'Alice' && aliceAttempts++ === 0) throw new Error('Temporary API outage');
    return { ok: true };
  });
  attachGame(io, {
    sessions: {}, roomCode: 'room-1', initialState: { state: initialState, etag },
    saveState: async (_code, state, expectedEtag) => {
      if (expectedEtag !== etag) throw Object.assign(new Error('Conflict'), { statusCode: 409 });
      storedState = structuredClone(state);
      etag = `version-${Number(etag.split('-')[1]) + 1}`;
      return { etag };
    },
    loadState: async () => ({ state: storedState, etag }),
  });
  const socket = new EventEmitter();
  socket.id = 'socket-1';
  socket.data = { username: 'Alice', session: { id: 'session-1', playerId: 'player-1', username: 'Alice' } };
  socket.use = () => {};
  socketMap.set(socket.id, socket);
  io.emit('connection', socket);
  await new Promise(resolve => socket.listeners('auth:login')[0](
    { idempotencyKey: 'score-login-operation-0001' }, resolve,
  ));
  const endGame = socket.listeners('game:end')[0];
  const payload = { idempotencyKey: 'end-operation-000001' };
  const firstResult = await new Promise(resolve => endGame(payload, resolve));

  assert.equal(firstResult.ok, false);
  assert.ok(storedState.pendingScorePersistence);
  assert.equal(storedState.pendingScorePersistence.operation.id,
    createGameOperation('player-1', 'game:end', payload.idempotencyKey, payload).id);
  assert.equal(Object.keys(storedState.operationReceipts || {}).length, 1);

  const retryResult = await new Promise(resolve => endGame(payload, resolve));

  assert.equal(retryResult.ok, true, JSON.stringify(retryResult));
  assert.equal(storedState.pendingScorePersistence, undefined);
  assert.equal(Object.keys(storedState.operationReceipts).length, 2);
  assert.equal(updateScore.mock.callCount(), 4);
});

test('restored final score work is claimed and verified before its snapshot commit', async context => {
  const io = new EventEmitter();
  const display = new EventEmitter();
  io.of = () => display;
  io.sockets = { sockets: new Map() };
  const state = createGameState();
  addMember(state, { username: 'Alice', connected: true });
  state.phase = 'finished';
  state.pendingScorePersistence = {
    operation: createGameOperation('player-1', 'game:end', 'end-game-operation-001', {}),
    result: { ok: true, statusCode: 200, message: 'Game ended.' },
    scores: { Alice: 100 },
    gameId: 'game-1',
  };
  let storedState = structuredClone(state);
  let etag = 'version-1';
  let claimedWorkerId;
  let verifiedWorkerId;
  context.mock.method(playerService, 'updateScore', async () => ({ ok: true }));

  attachGame(io, {
    sessions: {},
    roomCode: 'room-1',
    initialState: { state, etag },
    claimPendingScorePersistence: async (_roomCode, workerId) => {
      claimedWorkerId = workerId;
      const claimedState = structuredClone(storedState);
      claimedState.pendingScorePersistence.lease = {
        workerId,
        expiresAt: Date.now() + 60_000,
      };
      return { state: claimedState, etag: 'version-2' };
    },
    loadOwnedPendingScorePersistence: async (_roomCode, workerId, operationId) => {
      verifiedWorkerId = workerId;
      assert.equal(operationId, state.pendingScorePersistence.operation.id);
      return {
        state: structuredClone({
          ...storedState,
          pendingScorePersistence: {
            ...storedState.pendingScorePersistence,
            lease: { workerId, expiresAt: Date.now() + 60_000 },
          },
        }),
        etag: 'version-2',
      };
    },
    saveState: async (_roomCode, nextState, expectedEtag) => {
      assert.equal(expectedEtag, 'version-2');
      storedState = structuredClone(nextState);
      etag = 'version-3';
      return { etag };
    },
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.ok(claimedWorkerId);
  assert.equal(verifiedWorkerId, claimedWorkerId);
  assert.equal(storedState.pendingScorePersistence, undefined);
  assert.equal(etag, 'version-3');
  assert.ok(storedState.operationReceipts[state.pendingScorePersistence.operation.id]);
});

test('pending final scores resume after another worker lease expires without a command', async context => {
  const io = new EventEmitter();
  io.of = () => new EventEmitter();
  io.sockets = { sockets: new Map() };
  const state = createGameState();
  addMember(state, { username: 'Alice', connected: true });
  state.phase = 'finished';
  state.pendingScorePersistence = {
    operation: createGameOperation('player-1', 'game:end', 'expired-score-lease-001', {}),
    result: { ok: true }, scores: { Alice: 100 }, gameId: 'game-1',
    lease: { workerId: 'dead-worker', expiresAt: Date.now() + 20 },
  };
  let storedState = structuredClone(state);
  let etag = 'version-1';
  const award = context.mock.method(playerService, 'updateScore', async () => ({ ok: true }));
  attachGame(io, {
    sessions: {}, roomCode: 'room-1', initialState: { state, etag },
    loadState: async () => ({ state: structuredClone(storedState), etag }),
    claimPendingScorePersistence: async (_code, workerId) => {
      if (storedState.pendingScorePersistence.lease.expiresAt > Date.now()) return undefined;
      storedState.pendingScorePersistence.lease = { workerId, expiresAt: Date.now() + 60_000 };
      etag = 'version-2';
      return { state: structuredClone(storedState), etag };
    },
    loadOwnedPendingScorePersistence: async () => ({ state: structuredClone(storedState), etag }),
    saveState: async (_code, nextState, expectedEtag) => {
      assert.equal(expectedEtag, etag);
      storedState = structuredClone(nextState);
      etag = 'version-3';
      return { etag };
    },
  });

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Score recovery timed out')), 1000);
    const poll = setInterval(() => {
      if (storedState.pendingScorePersistence) return;
      clearInterval(poll);
      clearTimeout(timeout);
      resolve();
    }, 10);
  });
  assert.equal(award.mock.callCount(), 1);
  assert.ok(storedState.operationReceipts[state.pendingScorePersistence.operation.id]);
});

test('round preparation returns a durable operation ID and polling reports completion', async context => {
  const io = new EventEmitter();
  const sockets = new Map();
  io.of = () => new EventEmitter();
  io.sockets = { sockets };
  const storedState = createGameState();
  for (const [index, username] of ['Alice', 'Bob', 'Cara'].entries()) {
    const { member } = addMember(storedState, {
      id: `player-${index + 1}`, username, connected: true, submitted: true,
    });
    member.submitted = true;
    storedState.submittedPrompts.push({
      text: `A sufficiently funny prompt for ${username}?`,
      source: 'game',
      tags: ['fun'],
      username,
    });
  }
  let etag = 'version-1';
  context.mock.method(promptService, 'getPrompts', async () => []);
  let finishGeneration;
  context.mock.method(aiPromptService, 'generatePrompts', () => new Promise(resolve => {
    finishGeneration = () => resolve({
      ok: true,
      prompts: [{ text: 'Why would a penguin apply for a library card?', source: 'ai' }],
    });
  }));
  const loadState = async () => ({ state: structuredClone(storedState), etag });
  const saveState = async (_code, nextState, expectedEtag) => {
    assert.equal(expectedEtag, etag);
    Object.keys(storedState).forEach(key => delete storedState[key]);
    Object.assign(storedState, structuredClone(nextState));
    etag = `version-${Number(etag.split('-')[1]) + 1}`;
    return { etag };
  };
  const claimPendingRoundPreparation = async (_code, workerId) => {
    const pending = storedState.pendingRoundPreparation;
    if (pending.lease && pending.lease.workerId !== workerId && pending.lease.expiresAt > Date.now()) return undefined;
    pending.lease = { workerId, expiresAt: Date.now() + 60_000 };
    etag = `version-${Number(etag.split('-')[1]) + 1}`;
    return { state: structuredClone(storedState), etag };
  };
  const loadOwnedPendingRoundPreparation = async (_code, workerId, operationId) => {
    const pending = storedState.pendingRoundPreparation;
    if (pending?.operation.id !== operationId || pending.lease.workerId !== workerId) return undefined;
    return { state: structuredClone(storedState), etag };
  };
  attachGame(io, {
    sessions: {}, roomCode: 'room-1', initialState: { state: storedState, etag },
    loadState, saveState, claimPendingRoundPreparation, loadOwnedPendingRoundPreparation,
  });
  const socket = new EventEmitter();
  socket.id = 'socket-host';
  socket.data = { session: { playerId: 'player-1', username: 'Alice' } };
  socket.use = () => {};
  sockets.set(socket.id, socket);
  io.emit('connection', socket);
  const login = await new Promise(resolve => socket.listeners('auth:login')[0](
    { idempotencyKey: 'round-login-operation-0001' }, resolve,
  ));
  assert.equal(login.ok, true);

  const accepted = await new Promise(resolve => socket.listeners('game:start')[0](
    { promptShortageAction: 'generate', idempotencyKey: 'round-start-operation-0001' }, resolve,
  ));
  assert.equal(accepted.status, 'pending');
  assert.ok(accepted.operationId);
  assert.equal(storedState.pendingRoundPreparation.operation.id, accepted.operationId);
  assert.equal(storedState.phase, 'lobby');

  const pendingStatus = await new Promise(resolve => socket.listeners('game:operation:status')[0](
    { operationId: accepted.operationId }, resolve,
  ));
  assert.equal(pendingStatus.status, 'pending');
  const otherSocket = new EventEmitter();
  otherSocket.id = 'socket-bob';
  otherSocket.data = { session: { playerId: 'player-2', username: 'Bob' } };
  otherSocket.use = () => {};
  sockets.set(otherSocket.id, otherSocket);
  io.emit('connection', otherSocket);
  const otherLogin = await new Promise(resolve => otherSocket.listeners('auth:login')[0](
    { idempotencyKey: 'round-bob-login-operation-01' }, resolve,
  ));
  assert.equal(otherLogin.ok, true);
  const unauthorizedStatus = await new Promise(resolve => otherSocket.listeners('game:operation:status')[0](
    { operationId: accepted.operationId }, resolve,
  ));
  assert.equal(unauthorizedStatus.statusCode, 404);
  for (let attempt = 0; !finishGeneration && attempt < 20; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(typeof finishGeneration, 'function');
  finishGeneration();
  for (let attempt = 0; storedState.pendingRoundPreparation && attempt < 20; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }

  const completedStatus = await new Promise(resolve => socket.listeners('game:operation:status')[0](
    { operationId: accepted.operationId }, resolve,
  ));
  assert.equal(completedStatus.status, 'completed');
  assert.equal(completedStatus.ok, true);
  assert.equal(storedState.phase, 'answers');
  assert.equal(storedState.pendingRoundPreparation, undefined);
});
