'use strict';

const apiRequest = require('../../shared/api-client');
const submitPrompt = require('./submit-prompt');

async function getPrompts(players, tags) {
  const { response, data } = await apiRequest('utils/get', 'POST', {
    players,
    tag_list: tags,
  });
  if (!response.ok || !Array.isArray(data)) {
    throw new Error(data?.msg || `Prompt retrieval failed (${response.status})`);
  }
  return data;
}

module.exports = { getPrompts, submitPrompt };
