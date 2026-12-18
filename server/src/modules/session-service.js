'use strict';

const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const ACCESS_SECONDS = 15 * 60;
const SESSION_SECONDS = 24 * 60 * 60;

function unauthorized() {
  return Object.assign(new Error('Session expired. Log in again.'), { statusCode: 401 });
}

function createSessionService({ store, secret, now = () => Math.floor(Date.now() / 1000) }) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) {
    throw new Error('SESSION_JWT_SECRET must contain at least 32 bytes');
  }
  const signing = { algorithm: 'HS256', issuer: 'quiplash', audience: 'quiplash-browser' };

  function issue(session) {
    return jwt.sign({
      sid: session.id, sub: session.playerId, iat: now(),
      exp: Math.min(now() + ACCESS_SECONDS, session.expiresAt),
    }, secret, signing);
  }

  async function authenticate(token) {
    let claims;
    try {
      claims = jwt.verify(token, secret, {
        algorithms: ['HS256'], issuer: signing.issuer, audience: signing.audience,
        clockTimestamp: now(),
      });
    } catch { throw unauthorized(); }
    if (typeof claims.sid !== 'string' || typeof claims.sub !== 'string') throw unauthorized();
    const session = await store.find(claims.sid);
    if (!session || session.revoked || session.expiresAt <= now() || session.playerId !== claims.sub) {
      throw unauthorized();
    }
    return session;
  }

  return {
    async create(player) {
      if (typeof player?.id !== 'string' || !player.id || typeof player.username !== 'string') {
        throw new Error('The authentication backend must return a stable player identity');
      }
      const session = {
        id: randomUUID(), playerId: player.id, username: player.username,
        expiresAt: now() + SESSION_SECONDS, ttl: SESSION_SECONDS,
      };
      await store.create(session);
      return { session, token: issue(session) };
    },
    authenticate,
    async refresh(token) {
      const session = await authenticate(token);
      return { session, token: issue(session) };
    },
    async revoke(token) {
      const session = await authenticate(token);
      await store.revoke(session.id);
    },
    async reserveRoomCreation(sessionId) {
      return store.reserveRoomCreation(sessionId);
    },
    async setCreatedRoom(sessionId, code) {
      return store.setCreatedRoom(sessionId, code);
    },
  };
}

module.exports = { createSessionService, ACCESS_SECONDS };
