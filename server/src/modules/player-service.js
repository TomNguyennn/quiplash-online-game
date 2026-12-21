'use strict';

const apiRequest = require('../../shared/api-client');

async function updateScore(username, score, idempotencyKey) {
  const { response, data } = await apiRequest('player/update', 'PUT', {
    username,
    add_to_games_played: 1,
    add_to_score: score,
  }, { 'Idempotency-Key': idempotencyKey }, username);
  if (typeof data?.result !== 'boolean' || typeof data?.msg !== 'string') {
    throw new Error(`Invalid player update response (${response.status})`);
  }
  return { ok: response.ok && data.result, statusCode: response.status, message: data.msg };
}

module.exports = { updateScore };
