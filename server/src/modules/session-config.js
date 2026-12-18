'use strict';

const { CosmosClient } = require('@azure/cosmos');
const { createSessionService } = require('./session-service');
const { createSessionStore } = require('./session-store');
const { createRoomService } = require('./room-service');

function configureSessions(environment = process.env) {
  const required = ['AZURE_COSMOS_DB_CONNECTION_STRING', 'DATABASE_NAME', 'SESSION_JWT_SECRET', 'APP_ORIGIN'];
  for (const name of required) {
    if (!environment[name]) throw new Error(`${name} is required for persistent sessions`);
  }
  const origin = new URL(environment.APP_ORIGIN);
  if (origin.origin !== environment.APP_ORIGIN ||
      (origin.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))) {
    throw new Error('APP_ORIGIN must be an HTTPS origin (HTTP is allowed on loopback for development)');
  }
  const client = new CosmosClient(environment.AZURE_COSMOS_DB_CONNECTION_STRING);
  const database = client.database(environment.DATABASE_NAME);
  const container = database.container('sessions');
  const sessions = createSessionService({ store: createSessionStore(container), secret: environment.SESSION_JWT_SECRET });
  const rooms = database.container('rooms');
  return { sessions, rooms: createRoomService(rooms), origin: origin.origin, close: () => client.dispose() };
}

module.exports = { configureSessions };
