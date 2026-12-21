'use strict';

const { createHash } = require('node:crypto');

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
  }
  return value;
}

function validateKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(key);
}

function createGameOperation(actorId, event, key, payload) {
  if (!validateKey(key)) throw Object.assign(new Error('A valid idempotency key is required.'), { statusCode: 400 });
  const operationId = createHash('sha256').update(`${actorId}:${event}:${key}`).digest('hex');
  const { idempotencyKey, ...input } = payload;
  return { id: operationId, actorId, event, requestHash: fingerprint(input) };
}

function findGameOperation(state, operation) {
  return state.operationReceipts?.[operation.id];
}

function recordGameOperation(state, operation, result) {
  state.operationReceipts ||= {};
  state.operationReceipts[operation.id] = {
    actorId: operation.actorId,
    event: operation.event,
    requestHash: operation.requestHash,
    result,
    createdAt: Date.now(),
  };
}

module.exports = {
  createGameOperation,
  findGameOperation,
  recordGameOperation,
  validateKey,
};
