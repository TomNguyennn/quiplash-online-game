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
    async create(player, operationId) {
      if (typeof player?.id !== 'string' || !player.id || typeof player.username !== 'string') {
        throw new Error('The authentication backend must return a stable player identity');
      }
      const session = {
        id: operationId || randomUUID(), playerId: player.id, username: player.username,
        expiresAt: now() + SESSION_SECONDS, ttl: SESSION_SECONDS,
      };
      try {
        await store.create(session);
        return { session, token: issue(session) };
      } catch (error) {
        if (error.code !== 409 || !operationId) throw error;
        const existing = await store.find(operationId);
        if (!existing || existing.playerId !== player.id || existing.revoked || existing.expiresAt <= now()) {
          throw Object.assign(new Error('Login operation has expired; retry with a new key.'), { statusCode: 409 });
        }
        return { session: existing, token: issue(existing) };
      }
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
    async reserveRoomCreation(sessionId, operationId) {
      return store.reserveRoomCreation(sessionId, operationId);
    },
    async setCreatedRoom(sessionId, operationId, code) {
      return store.setCreatedRoom(sessionId, operationId, code);
    },
  };
}

module.exports = { createSessionService, ACCESS_SECONDS };
