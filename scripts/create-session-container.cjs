'use strict';

require('dotenv').config({ quiet: true });
const { CosmosClient } = require('@azure/cosmos');

async function main() {
  const databaseName = process.argv[2];
  if (!databaseName) throw new Error('Usage: node scripts/create-session-container.cjs DATABASE_NAME');
  const connectionString = process.env.AZURE_COSMOS_DB_CONNECTION_STRING;
  if (!connectionString) throw new Error('AZURE_COSMOS_DB_CONNECTION_STRING is required');
  const client = new CosmosClient(connectionString);
  try {
    const database = client.database(databaseName);
    const { resource: offer } = await database.readOffer();
    if (!offer) throw new Error('Migrate the database to shared throughput before creating sessions');
    const { resource: sessionContainer } = await database.containers.createIfNotExists({
      id: 'sessions', partitionKey: { paths: ['/id'] }, defaultTtl: -1,
    });
    if (JSON.stringify(sessionContainer.partitionKey.paths) !== JSON.stringify(['/id']) || sessionContainer.defaultTtl === undefined) {
      throw new Error('Existing sessions container must use /id partitioning and enable TTL');
    }
    const { resource: roomContainer } = await database.containers.createIfNotExists({
      id: 'rooms', partitionKey: { paths: ['/code'] }, defaultTtl: -1,
    });
    if (JSON.stringify(roomContainer.partitionKey.paths) !== JSON.stringify(['/code'])) {
      throw new Error('Existing rooms container must use /code partitioning');
    }
    console.log('The session and room containers are ready.');
  } finally { client.dispose(); }
}

main().catch(error => {
  console.error('Error category:', error.name, 'status:', error.code || error.statusCode || 'unavailable');
  const connection = process.env.AZURE_COSMOS_DB_CONNECTION_STRING || '';
  const key = /AccountKey=([^;]+)/.exec(connection)?.[1];
  let detail = String(error.message || '').replaceAll(connection || '\0', '[redacted]');
  if (key) detail = detail.replaceAll(key, '[redacted]');
  console.error(detail.slice(0, 1000));
  console.error('Session container setup failed. Check the database name, connection configuration, and container schema.');
  process.exitCode = 1;
});
