'use strict';

const express = require('express');
const { readSessionToken } = require('./session-routes');

function createRoomRoutes({ rooms, sessions, origin }) {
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
      const room = await rooms.create(request.session);
      response.status(201).json({ ok: true, code: room.code, roomId: room.roomId });
    } catch {
      response.status(503).json({ ok: false, message: 'Could not create a room.' });
    }
  });
  router.post('/:code/join', async (request, response) => {
    try {
      const result = await rooms.join(request.params.code, request.session);
      response.json({ ok: true, code: result.room.code, roomId: result.room.roomId,
        role: result.member.role, membershipStatus: result.status });
    } catch (error) {
      response.status(error.statusCode || 503).json({ ok: false,
        message: error.statusCode === 404 ? 'Room not found.' : error.statusCode === 409
          ? error.message : 'Could not join room.' });
    }
  });
  return router;
}

module.exports = { createRoomRoutes };
