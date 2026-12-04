const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildPromptPool } = require('../server/src/game/prompt-pool');
const { prepareRound } = require('../server/src/game/prepare-round');
const { createGameState, addMember } = require('../server/src/game/game-state');
const prompts = (source, count) => Array.from({ length: count }, (_, index) => ({ text: `${source} prompt ${index}`, source }));

for (const [previousSlots, slots, expectedNew] of [[0, 3, 2], [3, 3, 1], [6, 3, 2], [0, 4, 2], [3, 4, 2]]) {
  test(`balances ${slots} slots after ${previousSlots} assigned prompts`, () => {
    const result = buildPromptPool({ past: prompts('past', 10), submitted: prompts('game', 10), generated: prompts('ai', 10), slots, previousSlots });
    assert.equal(result.prompts.filter(prompt => prompt.source !== 'past').length, expectedNew);
    assert.equal(result.missing, 0);
  });
}

test('current submissions returned by the API never count as past', () => {
  const submitted = prompts('game', 3);
  const result = buildPromptPool({ past: submitted.map(prompt => ({ ...prompt, source: 'past' })), submitted, generated: prompts('ai', 1), slots: 3 });
  assert.equal(result.prompts.filter(prompt => prompt.source === 'past').length, 0);
  assert.equal(result.pastShortfall, 1);
});

function fixture() {
  const state = createGameState();
  for (const username of ['Alice', 'Bob', 'Carol']) addMember(state, { username, connected: true });
  const calls = [];
  const services = {
    getPrompts: async () => [],
    generatePrompts: async count => {
      const offset = calls.length;
      calls.push(count);
      return { ok: true, prompts: prompts('ai', count).map(prompt => ({ ...prompt, text: prompt.text + offset })) };
    },
  };
  return { state, services, calls };
}

test('retrieves Python prompts alongside submitted tags for the half-past prompt pool', async () => {
  const { state, services } = fixture();
  addMember(state, { username: 'Dave', connected: true });
  state.submittedPrompts.push({ text: 'A submitted prompt', tags: ['funny', 'Python'], source: 'game' });
  services.getPrompts = async (players, tags) => {
    assert.deepEqual(players, ['Alice', 'Bob', 'Carol', 'Dave']);
    assert.deepEqual(tags, ['Python', 'funny']);
    return [{ texts: [{ language: 'en', text: 'An existing Python prompt' }] }];
  };

  await prepareRound(state, services);

  assert.equal(state.prompts.length, 2);
  assert.equal(state.prompts.filter(prompt => prompt.source === 'past').length, 1);
});

test('shortage waits without consuming prompts, and late submissions allow retry', async () => {
  const { state, services } = fixture();
  const waiting = await prepareRound(state, services);
  assert.equal(waiting.promptShortage.count, 2);
  assert.equal(state.round, 0);
  assert.equal(state.usedPrompts.size, 0);
  state.submittedPrompts.push(...prompts('game', 2));
  assert.equal((await prepareRound(state, services)).ok, true);
  assert.equal(state.assignedSlots, 3);
});

test('host-approved generation fills the shortage', async () => {
  const { state, services, calls } = fixture();
  assert.equal((await prepareRound(state, services, 'generate')).ok, true);
  assert.deepEqual(calls, [1, 2]);
});

test('player changes during preparation prevent committing a round', async () => {
  const { state, services } = fixture();
  services.generatePrompts = async () => {
    state.players[0].connected = false;
    return { ok: true, prompts: prompts('ai', 3) };
  };
  await assert.rejects(prepareRound(state, services), /Players changed/);
  assert.equal(state.round, 0);
});

test('API errors leave the round unchanged', async () => {
  const { state, services } = fixture();
  state.submittedPrompts.push({ text: 'A submitted prompt', tags: ['funny'], source: 'game' });
  services.getPrompts = async () => { throw new Error('API offline'); };
  await assert.rejects(prepareRound(state, services), /API offline/);
  assert.equal(state.assignedSlots, 0);
});

test('duplicate AI output exhausts bounded retries without consuming prompts', async () => {
  const { state, services, calls } = fixture();
  services.generatePrompts = async count => {
    calls.push(count);
    return { ok: true, prompts: prompts('ai', 1) };
  };
  assert.equal((await prepareRound(state, services, 'generate')).ok, false);
  assert.equal(calls.length, 3);
  assert.equal(state.usedPrompts.size, 0);
});

test('previously assigned text cannot be selected again', () => {
  const result = buildPromptPool({ past: prompts('past', 2), submitted: prompts('game', 2), generated: [], slots: 2, previousSlots: 2, used: new Set(['past prompt 0', 'game prompt 0']), random: () => 0 });
  assert.deepEqual(new Set(result.prompts.map(prompt => prompt.text)), new Set(['past prompt 1', 'game prompt 1']));
});
