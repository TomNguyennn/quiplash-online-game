'use strict';

const { CosmosClient } = require('@azure/cosmos');
const { createSessionService } = require('./session-service');
const { createSessionStore } = require('./session-store');
const { createRoomService } = require('./room-service');

function configureSessions(environment = process.env, { createClient } = {}) {
  const required = ['AZURE_COSMOS_DB_CONNECTION_STRING', 'DATABASE_NAME', 'SESSION_JWT_SECRET', 'APP_ORIGIN'];
  for (const name of required) {
    if (!environment[name]) throw new Error(`${name} is required for persistent sessions`);
  }
  const origin = new URL(environment.APP_ORIGIN);
  if (origin.origin !== environment.APP_ORIGIN ||
      (origin.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))) {
    throw new Error('APP_ORIGIN must be an HTTPS origin (HTTP is allowed on loopback for development)');
  }
  const client = createClient
    ? createClient(environment.AZURE_COSMOS_DB_CONNECTION_STRING)
    : new CosmosClient(environment.AZURE_COSMOS_DB_CONNECTION_STRING);
  const database = client.database(environment.DATABASE_NAME);
  const sessionContainer = database.container('sessions');
  const sessions = createSessionService({ store: createSessionStore(sessionContainer), secret: environment.SESSION_JWT_SECRET });
  const roomContainerName = environment.RoomsContainerName || 'rooms';
  const roomPartitionKeyPath = environment.RoomPartitionKeyPath || '/code';
  const rooms = database.container(roomContainerName);
  return {
    sessions,
    rooms: createRoomService(rooms, { partitionKeyPath: roomPartitionKeyPath }),
    origin: origin.origin,
    ready: () => Promise.all([
      database.read(),
      sessionContainer.read(),
      rooms.read(),
    ]),
    close: () => client.dispose(),
  };
}

module.exports = { configureSessions };
