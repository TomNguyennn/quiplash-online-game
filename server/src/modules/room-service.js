'use strict';

const { randomBytes, randomUUID } = require('node:crypto');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ATTEMPTS = 8;

function createRoomService(container) {
  function createCode() {
    return Array.from(randomBytes(6), byte => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
  }

  return {
    async create(host) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const code = createCode();
        const room = { id: code, roomId: randomUUID(), code, hostId: host.id,
          state: { phase: 'lobby', round: 0, players: [], audience: [] }, ttl: -1 };
        try {
          await container.items.create(room);
          return room;
        } catch (error) {
          if (error.code !== 409) throw error;
        }
      }
      throw new Error('Could not allocate a unique room code.');
    },
    async findByCode(code) {
      const normalized = typeof code === 'string' ? code.toUpperCase() : '';
      if (!/^[A-HJ-NP-Z2-9]{6}$/.test(normalized)) return undefined;
      try {
        return (await container.item(normalized, normalized).read()).resource;
      } catch (error) {
        if (error.code === 404) return undefined;
        throw error;
      }
    },
    async join(code, identity) {
      const room = await this.findByCode(code);
      if (!room) throw Object.assign(new Error('Room not found.'), { statusCode: 404 });
      const members = [...room.state.players, ...room.state.audience];
      const existing = members.find(member => member.id === identity.id);
      if (existing) return { room, member: existing, status: 'ALREADY_EXISTS' };
      const isPlayer = room.state.phase === 'lobby' && room.state.players.length < 8;
      const member = { id: identity.id, username: identity.username, role: isPlayer ? 'player' : 'audience',
        connected: true, joinedAt: Date.now() };
      (isPlayer ? room.state.players : room.state.audience).push(member);
      try {
        const { resource } = await container.item(room.id, room.code).replace(room, { ifMatch: room._etag });
        return { room: resource, member, status: isPlayer ? 'PLAYER_ADDED' : 'AUDIENCE_ADDED' };
      } catch (error) {
        if (error.code === 412) throw Object.assign(new Error('Room changed; retry joining.'), { statusCode: 409 });
        throw error;
      }
    },
  };
}

module.exports = { createRoomService };
