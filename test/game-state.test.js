const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createGameState, addMember, startRound } = require('../server/src/game/game-state');
const { buildPromptPool } = require('../server/src/game/prompt-pool');

test('assigns the first eight lobby members as players and later members as audience', () => {
  const state = createGameState();
  for (let index = 1; index <= 9; index++) {
    addMember(state, { username: `Player${index}` });
  }

  assert.equal(state.players.length, 8);
  assert.equal(state.players[0].username, 'Player1');
  assert.equal(state.admin, 'Player1');
  assert.deepEqual(state.audience.map(({ username }) => username), ['Player9']);
});

test('members joining after the game starts are audience and cannot answer', () => {
  const state = createGameState();
  for (let index = 1; index <= 3; index++) addMember(state, { username: `Player${index}` });
  startRound(state, Array.from({ length: 3 }, (_, index) => ({ text: `Round prompt ${index}`, source: 'ai' })));
  const { member } = addMember(state, { username: 'LatePlayer' });

  assert.equal(member.role, 'audience');
  assert.equal(state.players.includes(member), false);
});

test('prompt pool includes an AI prompt and does not repeat prompt text', () => {
  const pool = buildPromptPool({
    past: [{ text: 'Past prompt', source: 'past' }],
    submitted: [{ text: ' past PROMPT ', source: 'game' }, { text: 'New prompt', source: 'game' }],
    generated: [{ text: 'AI prompt', source: 'ai' }, { text: 'Another AI prompt', source: 'ai' }],
    slots: 4,

  });

  assert.equal(pool.prompts.some(prompt => prompt.source === 'ai'), true);
  assert.equal(new Set(pool.prompts.map(({ text }) => text.trim().toLowerCase())).size, pool.prompts.length);
});
