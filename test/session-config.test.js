'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { configureSessions } = require('../server/src/modules/session-config');

function createEnvironment(overrides = {}) {
  return {
    AZURE_COSMOS_DB_CONNECTION_STRING: 'AccountEndpoint=https://cosmos.example;AccountKey=secret;',
    DATABASE_NAME: 'quiplash',
    SESSION_JWT_SECRET: 'session-secret-that-is-at-least-32-bytes',
    APP_ORIGIN: 'https://quiplash.example',
    ...overrides,
  };
}

function createCosmosClient({ failContainer } = {}) {
  const reads = [];
  let closed = false;
  const database = {
    read: async () => reads.push('database'),
    container: name => ({
      read: async () => {
        reads.push(name);
        if (name === failContainer) throw new Error(`${name} container unavailable`);
      },
    }),
  };
  return {
    client: {
      database: () => database,
      dispose: () => { closed = true; },
    },
    reads,
    isClosed: () => closed,
  };
}

test('persistence readiness reads the database and required containers', async () => {
  const cosmos = createCosmosClient();
  const configuration = configureSessions(createEnvironment(), {
    createClient: () => cosmos.client,
  });

  await configuration.ready();

  assert.deepEqual(cosmos.reads.sort(), ['database', 'rooms', 'sessions']);
  configuration.close();
  assert.equal(cosmos.isClosed(), true);
});

test('persistence readiness rejects when a required container is unavailable', async () => {
  const cosmos = createCosmosClient({ failContainer: 'rooms' });
  const configuration = configureSessions(createEnvironment(), {
    createClient: () => cosmos.client,
  });

  await assert.rejects(configuration.ready(), /rooms container unavailable/);
});
