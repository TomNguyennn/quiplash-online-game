'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createRoomRoutes } = require('../server/src/modules/room-routes');
const { createRoomService } = require('../server/src/modules/room-service');

function createRoomContainer() {
  const records = new Map();
  return {
    records,
    items: {
      async create(room) {
        if (records.has(room.code)) throw Object.assign(new Error('Conflict'), { code: 409 });
        room._etag = 'version-1';
        records.set(room.code, structuredClone(room));
        return { resource: structuredClone(room) };
      },
    },
    item(id) {
      return {
        async read() {
          const room = records.get(id);
          if (!room) throw Object.assign(new Error('Not found'), { code: 404 });
          return { resource: structuredClone(room) };
        },
      };
    },
  };
}

test('HTTP room creation returns the same room after a lost response retry', async context => {
  const container = createRoomContainer();
  const rooms = createRoomService(container);
  const session = { id: 'session-1', playerId: 'player-1', username: 'Alice' };
  let reservation;
  const sessions = {
    async authenticate() { return session; },
    async reserveRoomCreation(_sessionId, operationId) {
      if (!reservation) reservation = { operationId, status: 'PENDING' };
      if (reservation.operationId !== operationId) return { status: 'ALREADY_CREATED' };
      if (reservation.status === 'CREATED') return { status: 'CREATED', code: reservation.code };
      return { status: reservation.status };
    },
    async setCreatedRoom(_sessionId, operationId, code) {
      if (reservation.operationId !== operationId) return false;
      reservation = { operationId, status: 'CREATED', code };
      return true;
    },
  };
  const app = express();
  const server = app.listen(0);
  await new Promise(resolve => server.on('listening', resolve));
  context.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://localhost:${server.address().port}`;
  app.use('/rooms', createRoomRoutes({ rooms, sessions, origin }));
  const headers = {
    Origin: origin, Cookie: 'quiplash_session=test-token',
    'X-Quiplash-Request': '1', 'Idempotency-Key': 'create-room-key-0001',
  };

  const firstResponse = await fetch(origin + '/rooms', { method: 'POST', headers });
  const first = await firstResponse.json();
  const retryResponse = await fetch(origin + '/rooms', { method: 'POST', headers });
  const retry = await retryResponse.json();

  assert.equal(firstResponse.status, 201);
  assert.equal(retryResponse.status, 200);
  assert.deepEqual(retry, first);
  assert.equal(container.records.size, 1);
});

test('HTTP room creation retries a pending reservation after a failed room write', async context => {
  const container = createRoomContainer();
  const createRoom = container.items.create;
  let shouldFail = true;
  container.items.create = async room => {
    if (shouldFail) {
      shouldFail = false;
      throw new Error('Temporary storage failure');
    }
    return createRoom(room);
  };
  const rooms = createRoomService(container);
  const session = { id: 'session-1', playerId: 'player-1', username: 'Alice' };
  let reservation;
  const sessions = {
    async authenticate() { return session; },
    async reserveRoomCreation(_sessionId, operationId) {
      if (!reservation) reservation = { operationId, status: 'PENDING' };
      if (reservation.status === 'PENDING') {
        return { status: 'PENDING', operationId: reservation.operationId };
      }
      if (reservation.operationId !== operationId) return { status: 'ALREADY_CREATED' };
      return reservation;
    },
    async setCreatedRoom(_sessionId, operationId, code) {
      if (reservation.operationId !== operationId) return false;
      reservation = { operationId, status: 'CREATED', code };
      return true;
    },
  };
  const app = express();
  const server = app.listen(0);
  await new Promise(resolve => server.on('listening', resolve));
  context.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://localhost:${server.address().port}`;
  app.use('/rooms', createRoomRoutes({ rooms, sessions, origin }));
  const headers = {
    Origin: origin, Cookie: 'quiplash_session=test-token',
    'X-Quiplash-Request': '1', 'Idempotency-Key': 'create-room-key-0001',
  };

  const failedResponse = await fetch(origin + '/rooms', { method: 'POST', headers });
  const recoveredResponse = await fetch(origin + '/rooms', { method: 'POST', headers: {
    ...headers, 'Idempotency-Key': 'recovered-room-key-0002',
  } });
  const recovered = await recoveredResponse.json();

  assert.equal(failedResponse.status, 503);
  assert.equal(recoveredResponse.status, 201);
  assert.equal(recovered.ok, true);
  assert.equal(container.records.size, 1);
  assert.equal(reservation.status, 'CREATED');
});
