'use strict';

const express = require('express');
const { readSessionToken } = require('./session-routes');
const { createGameOperation } = require('./idempotency');
const { enforceRateLimit, rateLimitKey, RATE_LIMITS } = require('./rate-limiter');
const telemetry = require('./telemetry');

function createRoomRoutes({ rooms, sessions, origin, rateLimiter }) {
  const router = express.Router();
  const expectedOrigin = new URL(origin).origin;
  router.use(express.json({ limit: '2kb' }));
  router.use(async (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    if (request.headers.origin !== expectedOrigin || request.headers['x-quiplash-request'] !== '1') {
      return response.status(403).json({ ok: false, message: 'Request origin rejected.' });
    }
    try {
      request.session = await sessions.authenticate(readSessionToken(request));
      next();
    } catch (error) {
      response.status(error.statusCode === 401 ? 401 : 503).json({ ok: false, message: 'A valid session is required.' });
    }
  });
  router.post('/', async (request, response) => {
    try {
      const operation = createGameOperation(request.session.id, 'room:create', request.headers['idempotency-key'], {});
      const reservation = await sessions.reserveRoomCreation(request.session.id, operation.id);
      if (reservation.status === 'ALREADY_CREATED') return response.status(409).json({ ok: false,
        message: 'This session has already created a room. You can still join another room.' });
      if (reservation.status === 'CREATED') {
        const existing = await rooms.findByCode(reservation.code);
        if (!existing) throw new Error('The session room reservation refers to a missing room.');
        return response.status(200).json({ ok: true, code: existing.code, roomId: existing.roomId });
      }
      const creationOperationId = reservation.operationId || operation.id;
      const room = await rooms.create(request.session, creationOperationId);
      if (!await sessions.setCreatedRoom(request.session.id, creationOperationId, room.code)) {
        throw new Error('Could not complete the session room reservation.');
      }
      response.status(201).json({ ok: true, code: room.code, roomId: room.roomId });
    } catch (error) {
      if (error.statusCode === 400 || error.statusCode === 409) {
        return response.status(error.statusCode).json({ ok: false, message: error.message });
      }
      response.status(503).json({ ok: false, message: 'Could not create a room.' });
    }
  });
  router.post('/:code/join', async (request, response) => {
    try {
      if (!await enforceRateLimit(rateLimiter,
        rateLimitKey('room-join', request.session.playerId), RATE_LIMITS.roomJoin, response)) return;
      const code = typeof request.params.code === 'string' ? request.params.code.toUpperCase() : '';
      const operation = createGameOperation(request.session.playerId, `room:join:${code}`,
        request.headers['idempotency-key'], { code });
      const result = await rooms.join(code, request.session, operation);
      response.json({ ok: true, code: result.room.code, roomId: result.room.roomId,
        role: result.member.role, membershipStatus: result.status });
    } catch (error) {
      response.status(error.statusCode || 503).json({ ok: false,
        message: error.statusCode === 404 ? 'Room not found.' : error.statusCode === 409
          ? error.message : 'Could not join room.' });
    }
  });
  router.post('/:code/disconnect', async (request, response) => {
    try {
      const code = request.params.code.toUpperCase();
      const operation = createGameOperation(request.session.playerId, `room:disconnect:${code}`,
        request.headers['idempotency-key'], { code });
      const result = await rooms.disconnect(code, request.session.playerId, Date.now(), operation);
      telemetry.record('recovery_outcome', { operation: 'disconnect', outcome: 'accepted' });
      response.json({ ok: true, reconnectDeadline: result.reconnectDeadline });
    } catch (error) {
      telemetry.record('recovery_outcome', {
        operation: 'disconnect', outcome: 'failed', statusCode: error.statusCode || 503,
      });
      response.status(error.statusCode || 503).json({ ok: false, message: error.message });
    }
  });
  router.post('/:code/reconnect', async (request, response) => {
    try {
      const code = request.params.code.toUpperCase();
      const operation = createGameOperation(request.session.playerId, `room:reconnect:${code}`,
        request.headers['idempotency-key'], { code });
      const result = await rooms.reconnect(code, request.session.playerId, Date.now(), operation);
      telemetry.record('recovery_outcome', { operation: 'reconnect', outcome: 'accepted' });
      response.json({ ok: true, code: result.room.code, role: result.role });
    } catch (error) {
      telemetry.record('recovery_outcome', {
        operation: 'reconnect', outcome: 'failed', statusCode: error.statusCode || 503,
      });
      response.status(error.statusCode || 503).json({ ok: false, message: error.message });
    }
  });
  return router;
}

module.exports = { createRoomRoutes };
