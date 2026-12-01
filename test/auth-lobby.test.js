const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const auth = require('../server/src/modules/auth-service');
const attachGame = require('../server/main');

test('auth service reads API result and keeps the function key server-side', async () => {
  const originalFetch = global.fetch;
  const originalEndpoint = process.env.AZURE_FUNCTIONS_ENDPOINT;
  const originalKey = process.env.AZURE_FUNCTION_API_KEY;
  process.env.AZURE_FUNCTIONS_ENDPOINT = 'http://api.test/';
  process.env.AZURE_FUNCTION_API_KEY = 'secret';
  global.fetch = async (url, options) => {
    assert.equal(url, 'http://api.test/player/login');
    assert.equal(options.headers['x-functions-key'], 'secret');
    assert.deepEqual(JSON.parse(options.body), { username: 'Alice', password: 'password1' });
    return { ok: true, json: async () => ({ result: false, msg: 'Incorrect.' }) };
  };
  try {
    assert.deepEqual(await auth.login({ username: 'Alice', password: 'password1' }), { ok: false, message: 'Incorrect.' });
    global.fetch = async () => ({ ok: true, json: async () => ({ unexpected: true }) });
    await assert.rejects(auth.register({ username: 'Alice', password: 'password1' }), /Invalid authentication response/);
    global.fetch = async () => { throw new Error('offline'); };
    await assert.rejects(auth.login({ username: 'Alice', password: 'password1' }), /offline/);
  } finally {
    global.fetch = originalFetch;
    if (originalEndpoint === undefined) delete process.env.AZURE_FUNCTIONS_ENDPOINT; else process.env.AZURE_FUNCTIONS_ENDPOINT = originalEndpoint;
    if (originalKey === undefined) delete process.env.AZURE_FUNCTION_API_KEY; else process.env.AZURE_FUNCTION_API_KEY = originalKey;
  }
});

test('only logged-in players join and disconnect updates the lobby', async () => {
  const originalLogin = auth.login;
  auth.login = async () => ({ ok: true, message: 'OK' });
  const io = new EventEmitter();
  const updates = [];
  io.on('lobby:players', players => updates.push(players));
  attachGame(io);
  const first = new EventEmitter();
  first.id = 'one'; first.data = {};
  const second = new EventEmitter();
  second.id = 'two'; second.data = {};
  const ack = (socket, event, payload) => new Promise(resolve => {
    if (payload === undefined) socket.emit(event, resolve);
    else socket.emit(event, payload, resolve);
  });
  try {
    io.emit('connection', first);
    io.emit('connection', second);
    assert.equal((await ack(first, 'lobby:join')).ok, false);
    assert.equal((await ack(first, 'auth:login', { username: 'Alice', password: 'password1' })).ok, true);
    assert.equal((await ack(first, 'lobby:join')).ok, true);
    assert.deepEqual(updates.at(-1), ['Alice']);
    await ack(second, 'auth:login', { username: 'alice', password: 'password1' });
    assert.equal((await ack(second, 'lobby:join')).ok, false);
    first.emit('disconnect');
    assert.deepEqual(updates.at(-1), []);
  } finally {
    auth.login = originalLogin;
  }
});
