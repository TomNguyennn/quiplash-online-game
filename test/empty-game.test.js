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

async function runningGame(context) {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  context.mock.method(auth, 'login', async () => ({ ok: true }));
  context.mock.method(prompts, 'submitPrompt', async () => ({ ok: true }));
  context.mock.method(prompts, 'getPrompts', async () => []);
  context.mock.method(ai, 'generatePrompts', async () => ({ ok: true, prompts: [{ text: 'Generated question', source: 'ai' }] }));
  const save = context.mock.method(players, 'updateScore', async () => ({ ok: true }));
  const io = new EventEmitter();
  const display = new EventEmitter();
  io.of = () => display;
  io.sockets = { sockets: new Map() };
  let latest;
  let displayState;
  io.on('game:state', value => { latest = value; });
  display.on('display:state', value => { displayState = value; });
  attachGame(io);
  display.emit('connection', new EventEmitter());
  async function join(username) {
    const socket = new EventEmitter();
    socket.id = username;
    socket.data = {};
    socket.disconnect = () => { socket.emit('disconnect'); };
    io.sockets.sockets.set(username, socket);
    io.emit('connection', socket);
    await request(socket, 'auth:login', { username });
    return socket;
  }
  const sockets = [];
  for (const username of ['Alice', 'Bob', 'Carol']) {
    const socket = await join(username);
    await request(socket, 'prompt:submit', { text: username + ' question', tags: ['Python'] });
    sockets.push(socket);
  }
  assert.equal((await request(sockets[0], 'game:start', {})).ok, true);
  return { sockets, join, save, state: () => latest, displayState: () => displayState };
}

test('an empty game resets after the last grace period while the display stays connected', async context => {
  const game = await runningGame(context);
  game.sockets[0].emit('disconnect');
  context.mock.timers.tick(10000);
  game.sockets[1].emit('disconnect');
  game.sockets[2].emit('disconnect');
  context.mock.timers.tick(299999);
  assert.equal(game.state().phase, 'answers');
  context.mock.timers.tick(1);
  assert.equal(game.state().phase, 'lobby');
  assert.equal(game.displayState().phase, 'lobby');
  assert.equal(game.state().round, 0);
  assert.deepEqual(game.state().players, []);
  assert.deepEqual(game.state().scores, {});
  assert.equal(game.state().admin, null);
  assert.equal(game.save.mock.callCount(), 0);
  await game.join('NewHost');
  assert.equal(game.state().admin, 'NewHost');
  assert.deepEqual(game.state().players, ['NewHost']);
});

test('reconnecting before the deadline preserves the running game', async context => {
  const game = await runningGame(context);
  game.sockets.forEach(socket => socket.emit('disconnect'));
  context.mock.timers.tick(299999);
  await game.join('Alice');
  context.mock.timers.tick(1);
  assert.equal(game.state().phase, 'answers');
  assert.equal(game.state().round, 1);
});

test('a connected audience member prevents reset and gets their own grace period', async context => {
  const game = await runningGame(context);
  const audience = await game.join('Spectator');
  assert.equal(game.state().participants.find(member => member.username === 'Spectator')?.connected, true);
  game.sockets.forEach(socket => socket.emit('disconnect'));
  context.mock.timers.tick(300000);
  assert.equal(game.state().phase, 'answers');
  audience.emit('disconnect');
  context.mock.timers.tick(299999);
  assert.equal(game.state().phase, 'answers');
  context.mock.timers.tick(1);
  assert.equal(game.state().phase, 'lobby');
});

test('a delayed prompt response cannot repopulate a reset lobby', async context => {
  const game = await runningGame(context);
  let completeSubmission;
  context.mock.method(prompts, 'submitPrompt', () => new Promise(resolve => { completeSubmission = resolve; }));
  const pending = request(game.sockets[0], 'prompt:submit', { text: 'A delayed question', tags: ['Python'] });
  game.sockets.forEach(socket => socket.emit('disconnect'));
  context.mock.timers.tick(300000);
  completeSubmission({ ok: true });
  assert.equal((await pending).statusCode, 409);
  assert.equal(game.state().phase, 'lobby');
  assert.deepEqual(game.state().players, []);
});

test('quitting transfers host immediately and preserves mid-game scores', async context => {
  const game = await runningGame(context);
  assert.equal((await request(game.sockets[0], 'game:quit')).ok, true);
  assert.equal(game.state().admin, 'Bob');
  const departed = game.state().participants.find(member => member.username === 'Alice');
  assert.equal(departed.inactive, true);
  assert.equal(departed.reconnectDeadline, undefined);
  assert.equal(game.state().scores.Alice, 0);
  assert.equal(game.sockets[0].data.username, undefined);
  assert.equal(game.save.mock.callCount(), 0);
});

test('the last quit resets immediately and a new lobby quit removes its score', async context => {
  const game = await runningGame(context);
  for (const socket of game.sockets) await request(socket, 'game:quit');
  assert.equal(game.state().phase, 'lobby');
  assert.equal(game.displayState().phase, 'lobby');
  assert.deepEqual(game.state().scores, {});
  const first = await game.join('First');
  await game.join('Second');
  await request(first, 'game:quit');
  assert.deepEqual(game.state().players, ['Second']);
  assert.deepEqual(game.state().scores, { Second: 0 });
  assert.equal(game.state().admin, 'Second');
  context.mock.timers.tick(300000);
  assert.deepEqual(game.state().players, ['Second']);
});

test('quitting does not bypass another player reconnect reservation', async context => {
  const game = await runningGame(context);
  game.sockets[0].emit('disconnect');
  await request(game.sockets[1], 'game:quit');
  await request(game.sockets[2], 'game:quit');
  assert.equal(game.state().phase, 'answers');
  context.mock.timers.tick(300000);
  assert.equal(game.state().phase, 'lobby');
});

test('late prompt completion after quitting is ignored even while the game continues', async context => {
  const game = await runningGame(context);
  let resolve;
  context.mock.method(prompts, 'submitPrompt', () => new Promise(done => { resolve = done; }));
  const pending = request(game.sockets[0], 'prompt:submit', { text: 'Delayed prompt', tags: ['Python'] });
  await request(game.sockets[0], 'game:quit');
  resolve({ ok: true });
  assert.equal((await pending).statusCode, 409);
  assert.equal(game.state().phase, 'answers');
});
