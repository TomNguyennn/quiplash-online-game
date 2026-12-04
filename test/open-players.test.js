'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createPlayers, registerPlayer } = require('../scripts/open-players.cjs');

test('uses all nine supplied valid accounts and their matching passwords', () => {
  const players = createPlayers();
  assert.deepEqual(players.map(player => player.username), [
    'aaaaa', 'bbbbb', 'ccccc', 'ddddd', 'eeeee', 'fffff', 'ggggg', 'hhhhh', 'iiiii',
  ]);
  assert.ok(players.every(player => player.password === player.username.repeat(2)));
});

test('an existing account can proceed to login', async () => {
  const page = { evaluate: async () => ({ ok: false, message: 'Username already exists.' }) };
  await assert.doesNotReject(registerPlayer(page, createPlayers()[0]));
});

test('registration errors are reported instead of treated as existing accounts', async () => {
  const page = { evaluate: async () => ({ ok: false, message: 'Server error' }) };
  await assert.rejects(registerPlayer(page, createPlayers()[0]), /Server error/);
});
