'use strict';

const { createHash, randomBytes } = require('node:crypto');
const telemetry = require('./telemetry');
const { createGameState } = require('../game/game-state');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ATTEMPTS = 16;
const ROOM_CODE_SPACE = CODE_ALPHABET.length ** 6;
const RECONNECT_WINDOW_MS = 5 * 60 * 1000;
const SCORE_PERSISTENCE_LEASE_MS = 5 * 60 * 1000;
const ROUND_PREPARATION_LEASE_MS = 5 * 60 * 1000;
const ROOM_LIFETIME_MS = 24 * 60 * 60 * 1000;
const ROOM_IDLE_GRACE_MS = 30 * 60 * 1000;
const NEW_GAME_ROOM_SIZE_BYTES = 512 * 1024;

function createRoomService(container, { partitionKeyPath = '/code' } = {}) {
  if (!['/code', '/roomId'].includes(partitionKeyPath)) {
    throw new Error('RoomPartitionKeyPath must be /code or /roomId');
  }

  function partitionKey(room) {
    return room[partitionKeyPath.slice(1)];
  }

  function createCode(seed) {
    const limit = Math.floor(256 / CODE_ALPHABET.length) * CODE_ALPHABET.length;
    let code = '';
    let counter = 0;
    while (code.length < 6) {
      const bytes = seed
        ? createHash('sha256').update(`${seed}:${counter++}`).digest()
        : randomBytes(16);
      for (const byte of bytes) {
        if (byte >= limit) continue;
        code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
        if (code.length === 6) break;
      }
    }
    return code;
  }

  const service = {
    async create(host, operationId) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const hostId = host.playerId || host.id;
        const code = createCode(operationId ? `${hostId}:${operationId}:${attempt}` : undefined);
        const room = { id: code, roomId: roomIdForCode(code), code, hostId,
          ...(operationId && { creationOperationId: operationId }),
          createdAt: Date.now(), ttl: -1,
          state: { phase: 'lobby', round: 0, players: [], audience: [] } };
        try {
          await container.items.create(room);
          return room;
        } catch (error) {
          if (error.code !== 409) throw error;
          if (operationId) {
            const existing = await this.findByCode(code);
            if (existing?.creationOperationId === operationId && existing.hostId === hostId) return existing;
          }
        }
      }
      throw new Error('Could not allocate a unique room code.');
    },
    async findByCode(code) {
      const normalized = typeof code === 'string' ? code.toUpperCase() : '';
      if (!/^[A-HJ-NP-Z2-9]{6}$/.test(normalized)) return undefined;
      const roomId = roomIdForCode(normalized);
      const key = partitionKeyPath === '/roomId' ? roomId : normalized;
      try {
        return (await container.item(normalized, key).read()).resource;
      } catch (error) {
        if (error.code === 404) return undefined;
        throw error;
      }
    },
    async loadGameState(code) {
      const room = await this.findByCode(code);
      if (!room) return undefined;
      if (!room.state?.players?.length && !room.state?.audience?.length) {
        const gameState = room.gameState || createGameState();
        return { state: withRoomAvailability(gameState, room), etag: room._etag };
      }
      const gameState = room.gameState || createGameState();
      gameState.scores ||= {};
      for (const role of ['players', 'audience']) {
        gameState[role] ||= [];
        for (const member of room.state?.[role] || []) {
          if ([...gameState.players, ...gameState.audience].some(value => value.id === member.id)) continue;
          gameState[role].push({ ...member, submitted: Boolean(member.submitted) });
          if (role === 'players') gameState.scores[member.username] ||= 0;
        }
      }
      return { state: withRoomAvailability(gameState, room), etag: room._etag };
    },
    async saveGameState(code, gameState, expectedEtag) {
      const room = await this.findByCode(code);
      if (!room) throw Object.assign(new Error('Room not found.'), { statusCode: 404 });
      if (room.closedAt) throw Object.assign(new Error('This room has closed.'), { statusCode: 410 });
      if (!expectedEtag || room._etag !== expectedEtag) {
        telemetry.record('database_conflict', {
          operation: 'room_snapshot', outcome: 'rejected', statusCode: 409,
        });
        throw Object.assign(new Error('Room state changed; reload before retrying.'), { statusCode: 409 });
      }
      room.gameState = gameState;
      room.lastGameActionAt = Date.now();
      synchronizeMembership(room, gameState);
      try {
        const { resource } = await container.item(room.id, partitionKey(room))
          .replace(room, { ifMatch: expectedEtag });
        return { etag: resource._etag };
      } catch (error) {
        if (error.code === 412) {
          telemetry.record('database_conflict', {
            operation: 'room_snapshot', outcome: 'rejected', statusCode: 409,
          });
          throw Object.assign(new Error('Room state changed; retry the update.'), { statusCode: 409 });
        }
        throw error;
      }
    },
    async claimPendingScorePersistence(code, workerId, now = Date.now()) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const room = await this.findByCode(code);
        const pending = room?.gameState?.pendingScorePersistence;
        if (!pending) return undefined;
        const lease = pending.lease;
        if (lease && lease.workerId !== workerId && lease.expiresAt > now) {
          return undefined;
        }
        pending.lease = { workerId, expiresAt: now + SCORE_PERSISTENCE_LEASE_MS };
        try {
          const { resource } = await container.item(room.id, partitionKey(room))
            .replace(room, { ifMatch: room._etag });
          return { state: resource.gameState, etag: resource._etag };
        } catch (error) {
          if (error.code !== 412) throw error;
        }
      }
      throw Object.assign(new Error('Could not claim pending score persistence.'), { statusCode: 409 });
    },
    async loadOwnedPendingScorePersistence(code, workerId, operationId, now = Date.now()) {
      const snapshot = await this.loadGameState(code);
      const pending = snapshot?.state?.pendingScorePersistence;
      if (!pending || pending.operation?.id !== operationId ||
          pending.lease?.workerId !== workerId || pending.lease.expiresAt <= now) {
        return undefined;
      }
      return snapshot;
    },
    async claimPendingRoundPreparation(code, workerId, now = Date.now()) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const room = await this.findByCode(code);
        const pending = room?.gameState?.pendingRoundPreparation;
        if (!pending) return undefined;
        const lease = pending.lease;
        if (lease && lease.workerId !== workerId && lease.expiresAt > now) {
          return undefined;
        }
        pending.lease = { workerId, expiresAt: now + ROUND_PREPARATION_LEASE_MS };
        try {
          const { resource } = await container.item(room.id, partitionKey(room))
            .replace(room, { ifMatch: room._etag });
          return { state: resource.gameState, etag: resource._etag };
        } catch (error) {
          if (error.code !== 412) throw error;
        }
      }
      throw Object.assign(new Error('Could not claim pending round preparation.'), { statusCode: 409 });
    },
    async loadOwnedPendingRoundPreparation(code, workerId, operationId, now = Date.now()) {
      const snapshot = await this.loadGameState(code);
      const pending = snapshot?.state?.pendingRoundPreparation;
      if (!pending || pending.operation?.id !== operationId ||
          pending.lease?.workerId !== workerId || pending.lease.expiresAt <= now) {
        return undefined;
      }
      return snapshot;
    },
    async renewMemberLease(code, playerId, socketId, now = Date.now()) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const room = await this.findByCode(code);
        if (!room || room.closedAt) return false;
        const member = [...(room.gameState?.players || []), ...(room.gameState?.audience || [])]
          .find(value => value.id === playerId && value.connectionLeaseId === socketId && value.connected);
        if (!member) return false;
        member.leaseExpiresAt = now + RECONNECT_WINDOW_MS;
        synchronizeMembership(room, room.gameState);
        try {
          await container.item(room.id, partitionKey(room)).replace(room, { ifMatch: room._etag });
          return true;
        } catch (error) {
          if (error.code !== 412) throw error;
        }
      }
      throw Object.assign(new Error('Could not renew room connection lease.'), { statusCode: 409 });
    },
    async join(code, identity, operation) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const room = await this.findByCode(code);
        if (!room) throw Object.assign(new Error('Room not found.'), { statusCode: 404 });
        if (room.closedAt) throw Object.assign(new Error('This room has closed.'), { statusCode: 410 });
        if (Date.now() - room.createdAt >= ROOM_LIFETIME_MS && !room.state.players.some(
          member => member.id === (identity.playerId || identity.id))) {
          throw Object.assign(new Error('This room is ending; create a new room.'), { statusCode: 410 });
        }
        if (room.gameState) synchronizeMembership(room, room.gameState);
        const members = [...room.state.players, ...room.state.audience];
        const memberId = identity.playerId || identity.id;
        const existing = members.find(member => member.id === memberId);
        if (existing?.connected && existing.leaseExpiresAt <= Date.now()) {
          throw Object.assign(new Error('Room connection lease expired.'), { statusCode: 410 });
        }
        if (existing && !existing.connected && existing.reconnectDeadline <= Date.now()) {
          throw Object.assign(new Error('Reconnect window expired.'), { statusCode: 410 });
        }
        const priorOperation = operation && room.joinOperations?.[operation.id];
        if (priorOperation) {
          if (priorOperation.requestHash !== operation.requestHash) {
            throw Object.assign(new Error('Idempotency key was already used for different input.'), { statusCode: 409 });
          }
          const member = members.find(value => value.id === priorOperation.memberId);
          if (!member && !existing) throw Object.assign(new Error('Room membership has expired.'), { statusCode: 410 });
          return { room, member: member || existing, status: priorOperation.status };
        }
        if (existing && !operation) return { room, member: existing, status: 'ALREADY_EXISTS' };
        const isPlayer = room.state.phase === 'lobby' && room.state.players.length < 8;
        const member = existing || { id: memberId, username: identity.username,
          role: isPlayer ? 'player' : 'audience', connected: false,
          reconnectDeadline: Date.now() + RECONNECT_WINDOW_MS, joinedAt: Date.now() };
        const status = existing ? 'ALREADY_EXISTS' : isPlayer ? 'PLAYER_ADDED' : 'AUDIENCE_ADDED';
        if (!existing) (isPlayer ? room.state.players : room.state.audience).push(member);
        if (operation) {
          room.joinOperations ||= {};
          room.joinOperations[operation.id] = {
            requestHash: operation.requestHash, memberId: member.id, status, createdAt: Date.now(),
          };
        }
        try {
          const { resource } = await container.item(room.id, partitionKey(room))
            .replace(room, { ifMatch: room._etag });
          return { room: resource, member, status };
        } catch (error) {
          if (error.code !== 412) throw error;
          telemetry.record('database_conflict', {
            operation: 'room_join', outcome: 'retry', statusCode: 412, attempt: attempt + 1,
          });
        }
      }
      throw Object.assign(new Error('Room changed repeatedly; retry joining.'), { statusCode: 409 });
    },
    async disconnect(code, playerId, now = Date.now(), operation) {
      return updateMember(code, playerId, member => {
        member.connected = false;
        member.reconnectDeadline = now + 5 * 60 * 1000;
        delete member.connectionLeaseId;
      }, 'room:disconnect', operation);
    },
    async reconnect(code, playerId, now = Date.now(), operation) {
      return updateMember(code, playerId, member => {
        if (!member.reconnectDeadline || member.reconnectDeadline <= now) {
          throw Object.assign(new Error('Reconnect window expired.'), { statusCode: 410 });
        }
        member.connected = true;
        member.leaseExpiresAt = now + RECONNECT_WINDOW_MS;
        delete member.reconnectDeadline;
      }, 'room:reconnect', operation);
    },
    async expireReservations(code, now = Date.now()) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const room = await this.findByCode(code);
        if (!room) return undefined;
        if (room.gameState) synchronizeMembership(room, room.gameState);
        const members = [...room.state.players, ...room.state.audience];
        const expired = members.filter(member => member.connected
          ? typeof member.leaseExpiresAt === 'number' && member.leaseExpiresAt <= now
          : typeof member.reconnectDeadline === 'number' && member.reconnectDeadline <= now);
        const abandonedCreation = members.length === 0 && !room.closedAt &&
          room.createdAt && room.createdAt <= now - 10 * 60 * 1000;
        const pastLifetime = room.createdAt && now - room.createdAt >= ROOM_LIFETIME_MS;
        const gamePhase = room.gameState?.phase || room.state.phase;
        const gameFinished = gamePhase === 'lobby' || gamePhase === 'game-over';
        const gameIdle = now - (room.lastGameActionAt || room.createdAt) >= ROOM_IDLE_GRACE_MS;
        const closeAgedRoom = pastLifetime && (gameFinished || gameIdle);
        if (!expired.length && !abandonedCreation && !closeAgedRoom) return room;
        room.membershipOperations ||= {};
        for (const member of expired) recordReservationExpiry(room, member);
        expireGameMembers(room, expired.map(member => member.username));
        room.state.players = room.state.players.filter(member => !expired.includes(member));
        room.state.audience = room.state.audience.filter(member => !expired.includes(member));
        if ((closeAgedRoom || room.state.players.length + room.state.audience.length === 0) &&
            !room.gameState?.pendingScorePersistence) {
          room.closedAt = now;
          room.ttl = 24 * 60 * 60;
        }
        try {
          return (await container.item(room.id, partitionKey(room))
            .replace(room, { ifMatch: room._etag })).resource;
        } catch (error) {
          if (error.code !== 412) throw error;
          telemetry.record('database_conflict', {
            operation: 'room_cleanup', outcome: 'retry', statusCode: 412, attempt: attempt + 1,
          });
        }
      }
      throw Object.assign(new Error('Room changed repeatedly; retry expiration.'), { statusCode: 409 });
    },
    async expireAllReservations(now = Date.now()) {
      const query = {
        query: `SELECT c.code FROM c WHERE
          EXISTS(SELECT VALUE member FROM member IN c.state.players
            WHERE member.connected = false AND member.reconnectDeadline <= @now) OR
          EXISTS(SELECT VALUE member FROM member IN c.state.players
            WHERE member.connected = true AND member.leaseExpiresAt <= @now) OR
          EXISTS(SELECT VALUE member FROM member IN c.state.audience
            WHERE member.connected = false AND member.reconnectDeadline <= @now) OR
          EXISTS(SELECT VALUE member FROM member IN c.state.audience
            WHERE member.connected = true AND member.leaseExpiresAt <= @now) OR
          EXISTS(SELECT VALUE member FROM member IN c.gameState.players
            WHERE member.connected = false AND member.reconnectDeadline <= @now) OR
          EXISTS(SELECT VALUE member FROM member IN c.gameState.players
            WHERE member.connected = true AND member.leaseExpiresAt <= @now) OR
          EXISTS(SELECT VALUE member FROM member IN c.gameState.audience
            WHERE member.connected = false AND member.reconnectDeadline <= @now) OR
          EXISTS(SELECT VALUE member FROM member IN c.gameState.audience
            WHERE member.connected = true AND member.leaseExpiresAt <= @now) OR
          (NOT IS_DEFINED(c.closedAt) AND c.createdAt <= @maxAge AND
            (c.gameState.phase IN ('lobby', 'game-over') OR
              c.lastGameActionAt <= @idleBefore OR
              (NOT IS_DEFINED(c.lastGameActionAt) AND c.createdAt <= @idleBefore) OR
              NOT IS_DEFINED(c.gameState))) OR
          (NOT IS_DEFINED(c.closedAt) AND c.createdAt <= @emptyBefore AND
            ARRAY_LENGTH(c.state.players) = 0 AND ARRAY_LENGTH(c.state.audience) = 0)`,
        parameters: [
          { name: '@now', value: now },
          { name: '@emptyBefore', value: now - 10 * 60 * 1000 },
          { name: '@maxAge', value: now - ROOM_LIFETIME_MS },
          { name: '@idleBefore', value: now - ROOM_IDLE_GRACE_MS },
        ],
      };
      const { resources } = await container.items.query(query, { maxItemCount: 100 }).fetchAll();
      const results = [];
      for (const { code } of resources) results.push(await this.expireReservations(code, now));
      return results;
    },
  };
  return service;

  async function updateMember(code, playerId, update, event, operation) {
    const room = await service.findByCode(code);
    if (!room) throw Object.assign(new Error('Room not found.'), { statusCode: 404 });
    const priorOperation = operation && room.membershipOperations?.[operation.id];
    if (priorOperation) {
      if (priorOperation.requestHash !== operation.requestHash) {
        throw Object.assign(new Error('Idempotency key was already used for different input.'), { statusCode: 409 });
      }
      const priorMember = [...room.state.players, ...room.state.audience].find(value => value.id === playerId);
      return { room, member: priorMember, ...priorOperation.result };
    }
    const member = [...room.state.players, ...room.state.audience].find(value => value.id === playerId);
    if (!member) throw Object.assign(new Error('Room membership not found.'), { statusCode: 404 });
    update(member);
    if (event === 'room:disconnect') delete member.leaseExpiresAt;
    const gameMember = [...(room.gameState?.players || []), ...(room.gameState?.audience || [])]
      .find(value => value.id === playerId || value.username.toLowerCase() === member.username.toLowerCase());
    if (gameMember) {
      gameMember.connected = member.connected;
      if (member.reconnectDeadline) gameMember.reconnectDeadline = member.reconnectDeadline;
      else delete gameMember.reconnectDeadline;
      delete gameMember.connectionLeaseId;
      if (member.leaseExpiresAt) gameMember.leaseExpiresAt = member.leaseExpiresAt;
      else delete gameMember.leaseExpiresAt;
    }
    const result = event === 'room:disconnect'
      ? { reconnectDeadline: member.reconnectDeadline }
      : { role: member.role };
    if (operation) {
      room.membershipOperations ||= {};
      room.membershipOperations[operation.id] = {
        requestHash: operation.requestHash, result, createdAt: Date.now(),
      };
    }
    try {
      const { resource } = await container.item(room.id, partitionKey(room))
        .replace(room, { ifMatch: room._etag });
      return { room: resource, member, ...result };
    } catch (error) {
      if (error.code === 412) {
        telemetry.record('database_conflict', {
          operation: event, outcome: 'rejected', statusCode: 409,
        });
        throw Object.assign(new Error('Room changed; retry the request.'), { statusCode: 409 });
      }
      throw error;
    }
  }
}

function withRoomAvailability(gameState, room) {
  if (typeof room.createdAt === 'number') {
    gameState.roomReadyForNewGame = !room.closedAt &&
      Date.now() - room.createdAt < ROOM_LIFETIME_MS &&
      Buffer.byteLength(JSON.stringify(room)) < NEW_GAME_ROOM_SIZE_BYTES;
  }
  if (room.closedAt) gameState.roomClosedAt = room.closedAt;
  else delete gameState.roomClosedAt;
  return gameState;
}

function synchronizeMembership(room, gameState) {
  room.state ||= { phase: 'lobby', players: [], audience: [] };
  const existingMembers = [...(room.state.players || []), ...(room.state.audience || [])];
  const membersByName = new Map(existingMembers.map(member => [member.username.toLowerCase(), member]));
  const gameMembers = [...(gameState.players || []), ...(gameState.audience || [])];
  const gameMemberNames = new Set(gameMembers.map(member => member.username.toLowerCase()));
  const pendingMembers = existingMembers.filter(member => {
    if (gameMemberNames.has(member.username.toLowerCase())) return false;
    if (member.connected) return true;
    return typeof member.reconnectDeadline === 'number' && member.reconnectDeadline > Date.now();
  });
  const toRoomMember = (member, role) => {
    const existing = membersByName.get(member.username.toLowerCase()) || {};
    const synchronized = {
      id: member.id || existing.id || member.username.toLowerCase(),
      username: member.username,
      role,
      connected: Boolean(member.connected),
      joinedAt: existing.joinedAt || Date.now(),
      submitted: Boolean(member.submitted),
      ...(member.inactive && { inactive: true }),
      ...(member.reconnectDeadline && { reconnectDeadline: member.reconnectDeadline }),
      ...(member.connectionLeaseId && { connectionLeaseId: member.connectionLeaseId }),
      ...(member.leaseExpiresAt && { leaseExpiresAt: member.leaseExpiresAt }),
    };
    return synchronized;
  };
  room.state = {
    ...room.state,
    phase: gameState.phase,
    players: (gameState.players || []).filter(member => !member.inactive)
      .map(member => toRoomMember(member, 'player'))
      .concat(pendingMembers.filter(member => member.role === 'player')),
    audience: (gameState.audience || []).filter(member => !member.inactive)
      .map(member => toRoomMember(member, 'audience'))
      .concat(pendingMembers.filter(member => member.role === 'audience')),
  };
}

function roomIdForCode(code) {
  const digest = createHash('sha256').update(`quiplash:room:${code}`).digest('hex');
  return `room-${digest}`;
}

function expireGameMembers(room, usernames) {
  const expiredNames = new Set(usernames.map(username => username.toLowerCase()));
  const gameState = room.gameState;
  if (!gameState) return;
  gameState.players ||= [];
  gameState.audience ||= [];
  const expire = member => {
    if (!expiredNames.has(member.username.toLowerCase())) return member;
    if (gameState.phase === 'lobby') return undefined;
    member.connected = false;
    member.inactive = true;
    delete member.reconnectDeadline;
    delete member.connectionLeaseId;
    delete member.leaseExpiresAt;
    return member;
  };
  gameState.players = gameState.players.map(expire).filter(Boolean);
  gameState.audience = gameState.audience.map(expire).filter(Boolean);
  if (gameState.phase === 'lobby') {
    for (const username of usernames) delete gameState.scores?.[username];
  }
  if (expiredNames.has(gameState.admin?.toLowerCase()) ||
      !gameState.players.some(player => player.username === gameState.admin && player.connected)) {
    gameState.admin = gameState.players.find(player => player.connected)?.username || null;
  }
}

function recordReservationExpiry(room, member) {
  const deadline = member.reconnectDeadline || member.leaseExpiresAt;
  const memberId = member.id || member.username.toLowerCase();
  const operationId = createHash('sha256')
    .update(`${room.code}:reservation-expire:${memberId}:${deadline}`).digest('hex');
  const requestHash = createHash('sha256')
    .update(JSON.stringify({ memberId, deadline })).digest('hex');
  room.membershipOperations[operationId] = {
    requestHash,
    result: { status: 'EXPIRED', memberId },
    createdAt: Date.now(),
  };
}

module.exports = { createRoomService, ROOM_CODE_SPACE };
