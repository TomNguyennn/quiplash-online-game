'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createGameState } = require('../server/src/game/game-state');
const { buildDisplayState } = require('../server/src/game/display-state');

function roundState() {
  return { ...createGameState(), phase: 'voting', round: 2,
    players: [{ username: 'Alice', connected: true }, { username: 'Bobby', connected: true }],
    audience: [{ username: 'Carol', connected: true }],
    scores: { Alice: 200, Bobby: 200 },
    prompts: [{ text: 'Question', answerers: ['Alice', 'Bobby'], answers: { Alice: 'First', Bobby: 'Second' }, votes: { Carol: 'Alice' } }],
  };
}

test('voting answers are anonymous and results reveal authors and points', () => {
  const state = roundState();
  assert.deepEqual(buildDisplayState(state).prompt.answers, [{ label: 'A', text: 'First' }, { label: 'B', text: 'Second' }]);
  state.phase = 'results';
  assert.deepEqual(buildDisplayState(state).prompt.answers[0], { label: 'A', text: 'First', username: 'Alice', votes: 1, points: 200 });
});

test('answer collection exposes counts without prompt text or answers', () => {
  const state = roundState();
  state.phase = 'answers';
  delete state.prompts[0].answers.Bobby;
  const snapshot = buildDisplayState(state);
  assert.equal(snapshot.prompt, null);
  assert.deepEqual(snapshot.players.map(({ received, expected }) => [received, expected]), [[1, 1], [0, 1]]);
});

test('counts repeated suggestions and preserves tied ranks', () => {
  const state = roundState();
  state.submittedPrompts = [{ username: 'Carol' }, { username: 'Carol' }];
  const snapshot = buildDisplayState(state);
  assert.deepEqual(snapshot.submissions, { Carol: 2 });
  assert.equal(snapshot.submissionCount, 2);
  assert.deepEqual(snapshot.standings.map(entry => entry.rank), [1, 1]);
});

test('an empty new game has no suggestions or prompt', () => {
  const snapshot = buildDisplayState(createGameState());
  assert.equal(snapshot.submissionCount, 0);
  assert.equal(snapshot.prompt, null);
});
