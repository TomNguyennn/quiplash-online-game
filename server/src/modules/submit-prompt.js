'use strict';

const apiRequest = require('../../shared/api-client');

async function submitPrompt({ username, text, tags }) {
  if (typeof username !== 'string' || !username.trim() ||
      typeof text !== 'string' || text.length < 20 || text.length > 100 ||
      !Array.isArray(tags) || tags.length === 0 ||
      tags.some(tag => typeof tag !== 'string' || tag.length < 2 || tag.length > 10)) {
    return { ok: false, statusCode: 400, message: 'Prompt must be 20–100 characters and include tags of 2–10 characters.' };
  }

  const { response, data } = await apiRequest('prompt/create', 'POST', {
    username: username.trim(),
    text,
    tags,
  });
  if (typeof data.result !== 'boolean' || typeof data.msg !== 'string') {
    return { ok: false, statusCode: response.status, message: 'Invalid prompt API response' };
  }
  return { ok: response.ok && data.result, statusCode: response.status, message: data.msg };
}

module.exports = submitPrompt;
