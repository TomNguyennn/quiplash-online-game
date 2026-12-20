'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSessionStore } = require('../server/src/modules/session-store');

function createContainer() {
  const session = { id: 'session-1', _etag: 'version-1' };
  return {
    session,
    item(id, partition) {
      assert.equal(id, session.id);
      assert.equal(partition, session.id);
      return {
        async read() { return { resource: structuredClone(session) }; },
        async replace(value, options) {
          if (options.ifMatch !== session._etag) throw Object.assign(new Error('Conflict'), { code: 412 });
          Object.assign(session, structuredClone(value), {
            _etag: `version-${Number(session._etag.split('-')[1]) + 1}`,
          });
        },
      };
    },
  };
}

test('room creation reservation returns its pending operation to any retry', async () => {
  const container = createContainer();
  const sessions = createSessionStore(container);

  const reservations = await Promise.all([
    sessions.reserveRoomCreation('session-1', 'operation-1'),
    sessions.reserveRoomCreation('session-1', 'operation-1'),
  ]);

  assert.deepEqual(reservations.map(value => value.status), ['PENDING', 'PENDING']);
  assert.deepEqual(await sessions.reserveRoomCreation('session-1', 'operation-2'), {
    status: 'PENDING',
    operationId: 'operation-1',
  });
  assert.equal(await sessions.setCreatedRoom('session-1', 'operation-1', 'ABC234'), true);
  assert.deepEqual(await sessions.reserveRoomCreation('session-1', 'operation-2'), {
    status: 'ALREADY_CREATED',
  });
});

test('room creation completion returns the same code for retries', async () => {
  const container = createContainer();
  const sessions = createSessionStore(container);
  await sessions.reserveRoomCreation('session-1', 'operation-1');

  assert.equal(await sessions.setCreatedRoom('session-1', 'operation-1', 'ABC234'), true);
  assert.equal(await sessions.setCreatedRoom('session-1', 'operation-1', 'ABC234'), true);
  assert.equal((await sessions.reserveRoomCreation('session-1', 'operation-1')).code, 'ABC234');
});
