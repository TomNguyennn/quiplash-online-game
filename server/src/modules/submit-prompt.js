'use strict';

const apiRequest = require('../../shared/api-client');

const STATUS_POLL_ATTEMPTS = 20;
const STATUS_POLL_INTERVAL_MS = 250;

async function submitPrompt({ username, text, tags, idempotencyKey }) {
  if (typeof username !== 'string' || !username.trim() ||
      typeof text !== 'string' || text.length < 20 || text.length > 100 ||
      !Array.isArray(tags) || tags.length === 0 ||
      tags.some(tag => typeof tag !== 'string' || tag.length < 2 || tag.length > 10)) {
    return { ok: false, statusCode: 400, message: 'Prompt must be 20–100 characters and include tags of 2–10 characters.' };
  }

  const normalizedUsername = username.trim();
  const headers = idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {};
  let { response, data } = await apiRequest('prompt/create', 'POST', {
    username: normalizedUsername,
    text,
    tags,
  }, headers, normalizedUsername);
  for (let attempt = 0; data.status === 'pending' && attempt < STATUS_POLL_ATTEMPTS; attempt += 1) {
    await delay(STATUS_POLL_INTERVAL_MS);
    ({ response, data } = await apiRequest('prompt/status', 'POST', {
      username: normalizedUsername,
    }, headers, normalizedUsername));
  }
  if (typeof data.result !== 'boolean' || typeof data.msg !== 'string') {
    return { ok: false, statusCode: response.status, message: 'Invalid prompt API response' };
  }
  return {
    ok: response.ok && data.result && data.status !== 'pending',
    statusCode: data.status === 'pending' ? 503 : response.status,
    message: data.msg,
    ...(typeof data.operationId === 'string' && { operationId: data.operationId }),
    ...(typeof data.status === 'string' && { status: data.status }),
  };
}

function delay(duration) {
  return new Promise(resolve => setTimeout(resolve, duration));
}

module.exports = submitPrompt;
