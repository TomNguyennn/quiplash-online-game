const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createGameState, addMember, removeMember } = require('../server/src/game/game-state');
const { advance, visibleScores } = require('../server/src/game/game-lifecycle');

function game() {
  const state = createGameState();
  for (const username of ['Alice', 'Bob', 'Carol']) addMember(state, { username, connected: true });
  return state;
}

test('lobby scores hide disconnected players and restore them on reconnect', () => {
  const state = game();
  state.players[0].connected = false;
  assert.deepEqual(visibleScores(state), { Bob: 0, Carol: 0 });
  state.players[0].connected = true;
  assert.deepEqual(visibleScores(state), { Alice: 0, Bob: 0, Carol: 0 });
});

test('expired lobby membership removes its score', () => {
  const state = game();
  removeMember(state, 'Alice');
  assert.equal(Object.hasOwn(state.scores, 'Alice'), false);
});

test('a mid-game disconnect keeps earned scores', () => {
  const state = game();
  state.phase = 'answers';
  state.players[0].connected = false;
  state.scores.Alice = 200;
  assert.equal(visibleScores(state).Alice, 200);
});

test('last round three result finishes directly and preserves tied winners', () => {
  const state = game();
  Object.assign(state, { phase: 'results', round: 3, prompts: [{}], scores: { Alice: 300, Bob: 300, Carol: 100 } });
  const result = advance(state);
  assert.equal(state.phase, 'game-over');
  assert.deepEqual(state.winners, ['Alice', 'Bob']);
  assert.deepEqual(result, { finished: true, finalScores: { Alice: 300, Bob: 300, Carol: 100 } });
  assert.equal(advance(state).finished, false);
  assert.equal(state.phase, 'lobby');
  assert.deepEqual(state.scores, { Alice: 0, Bob: 0, Carol: 0 });
});

for (const round of [1, 2]) {
  test('round ' + round + ' still shows standings', () => {
    const state = game();
    Object.assign(state, { phase: 'results', round, prompts: [{}] });
    advance(state);
    assert.equal(state.phase, 'scores');
  });
}
