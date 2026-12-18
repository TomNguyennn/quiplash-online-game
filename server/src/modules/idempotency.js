'use strict';

const { createHash } = require('node:crypto');

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function validateKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(key);
}

async function executeIdempotently(container, { key, actorId, operation, input, execute }) {
  if (!validateKey(key)) throw Object.assign(new Error('A valid idempotency key is required.'), { statusCode: 400 });
  const id = createHash('sha256').update(`${actorId}:${operation}:${key}`).digest('hex');
  const requestHash = fingerprint(input);
  const partition = operation.roomId || actorId;
  try {
    const result = await execute();
    const receipt = { id, partition, actorId, operation: operation.name || operation,
      requestHash, status: 'completed', result, ttl: 86400 };
    await container.items.create(receipt);
    return result;
  } catch (error) {
    if (error.code !== 409) throw error;
    const { resource } = await container.item(id, partition).read();
    if (resource.requestHash !== requestHash) {
      throw Object.assign(new Error('Idempotency key was already used for different input.'), { statusCode: 409 });
    }
    return resource.result;
  }
}

module.exports = { executeIdempotently, validateKey };
