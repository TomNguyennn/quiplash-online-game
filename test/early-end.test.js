const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const attachGame = require('../server/main');
const auth = require('../server/src/modules/auth-service');
const prompts = require('../server/src/modules/prompt-service');
const ai = require('../server/src/modules/ai-prompt-service');
const players = require('../server/src/modules/player-service');

async function request(socket, event, ...payload) {
  let response;
  await socket.listeners(event)[0](...payload, result => { response = result; });
  return response;
}

for (const persistenceFails of [false, true]) {
  test(`early ending publishes final results and releases the transition lock (save failure: ${persistenceFails})`, async context => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    context.mock.method(auth, 'login', async () => ({ ok: true }));
    context.mock.method(prompts, 'submitPrompt', async () => ({ ok: true }));
    context.mock.method(prompts, 'getPrompts', async () => []);
    context.mock.method(ai, 'generatePrompts', async () => ({ ok: true, prompts: [{ text: 'Generated question', source: 'ai' }] }));
    const saved = [];
    context.mock.method(players, 'updateScore', async (username, score) => {
      saved.push({ username, score });
      if (persistenceFails) throw new Error('API unavailable');
      return { ok: true };
    });
    const io = new EventEmitter();
    io.sockets = { sockets: new Map() };
    let latest;
    io.on('game:state', state => { latest = state; });
    attachGame(io);
    const sockets = [];
    for (const username of ['Alice', 'Bob', 'Carol']) {
      const socket = new EventEmitter();
      socket.id = username;
      socket.data = {};
      io.sockets.sockets.set(username, socket);
      io.emit('connection', socket);
      await request(socket, 'auth:login', { username });
      await request(socket, 'prompt:submit', { text: username + ' question', tags: ['Python'] });
      sockets.push(socket);
    }
    const host = sockets[0];
    assert.equal((await request(host, 'game:start', {})).ok, true);
    await request(host, 'game:advance', {});
    assert.equal(latest.phase, 'scores');
    sockets[2].emit('disconnect');
    const result = await request(host, 'game:end');
    assert.equal(result.ok, !persistenceFails, JSON.stringify(result));
    assert.equal(latest.phase, 'game-over');
    assert.deepEqual(latest.winners, ['Alice', 'Bob', 'Carol']);
    assert.equal(saved.length, 3);
    assert.equal((await request(host, 'game:end')).ok, false);
    assert.equal(saved.length, 3);
    assert.equal((await request(host, 'game:advance', {})).ok, true);
    assert.equal(latest.phase, 'lobby');
  });
}
