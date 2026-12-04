'use strict';

const { buildPromptPool } = require('./prompt-pool');
const { startRound } = require('./game-state');

async function prepareRound(state, services, action = 'wait') {
  const players = state.players.filter(player => player.connected);
  if (players.length < 3 || state.players.some(player => player.reconnectDeadline)) {
    throw new Error('Waiting for at least three connected players and reconnect windows to finish.');
  }
  const roster = players.map(player => player.username).join('\n');
  const slots = players.length % 2 ? players.length : players.length / 2;
  const tags = [...new Set(state.submittedPrompts.flatMap(prompt => prompt.tags || []))];
  const fetched = tags.length ? await services.getPrompts(players.map(player => player.username), tags) : [];
  const past = fetched.flatMap(prompt => (prompt.texts || []).filter(text => text.language === 'en').map(text => ({ text: text.text, source: 'past' })));
  const generated = [];
  async function generate(count) {
    const result = await services.generatePrompts(count);
    if (!result.ok) throw new Error(result.message);
    generated.push(...result.prompts);
  }
  if (!state.assignedSlots) await generate(1);
  const select = () => buildPromptPool({ past, submitted: state.submittedPrompts, generated, slots, previousSlots: state.assignedSlots, used: state.usedPrompts });
  let selection = select();
  if (action === 'generate') {
    for (let attempt = 0; (selection.missing || selection.missingAi) && attempt < 2; attempt++) {
      await generate(Math.max(selection.missing, 1));
      selection = select();
    }
  }
  if (roster !== state.players.filter(player => player.connected).map(player => player.username).join('\n') || state.players.some(player => player.reconnectDeadline)) {
    throw new Error('Players changed while preparing the round. Please retry.');
  }
  if (selection.missingAi) throw new Error('No unique AI prompt available. Please retry.');
  if (selection.missing) {
    state.promptShortage = { count: selection.missing, message: `Submit ${selection.missing} more unique prompts, or let the host generate them with AI.` };
    return { ok: false, statusCode: 409, promptShortage: state.promptShortage, message: state.promptShortage.message };
  }
  state.promptShortage = null;
  state.promptNotice = selection.pastShortfall ? `${selection.pastShortfall} unavailable past prompts were replaced with new prompts.` : '';
  startRound(state, selection.prompts);
  state.assignedSlots += slots;
  return { ok: true, message: state.promptNotice || 'Round started.' };
}

module.exports = { prepareRound };
