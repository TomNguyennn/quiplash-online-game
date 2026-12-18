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
  const receipt = { id, partition, actorId, operation: operation.name || operation,
    requestHash, status: 'pending', createdAt: Date.now(), ttl: 86400 };
  try {
    await container.items.create(receipt);
  } catch (error) {
    if (error.code !== 409) throw error;
    const { resource } = await container.item(id, partition).read();
    if (resource.requestHash !== requestHash) {
      throw Object.assign(new Error('Idempotency key was already used for different input.'), { statusCode: 409 });
    }
    if (resource.status !== 'completed') {
      throw Object.assign(new Error('Operation is still processing. Retry with the same key.'), { statusCode: 409 });
    }
    return resource.result;
  }

  try {
    const result = await execute();
    receipt.status = 'completed';
    receipt.result = result;
    await container.item(id, partition).replace(receipt);
    return result;
  } catch (error) {
    receipt.status = 'failed';
    receipt.errorCode = error.statusCode || 500;
    try { await container.item(id, partition).replace(receipt); } catch { /* Preserve the original operation error. */ }
    throw error;
  }
}

module.exports = { executeIdempotently, validateKey };
