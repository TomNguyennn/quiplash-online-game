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
    return { ok: true, status: 200, json: async () => ({ result: false, msg: 'Incorrect.' }) };
  };
  try {
    assert.deepEqual(await auth.login({ username: 'Alice', password: 'password1' }), { ok: false, statusCode: 200, message: 'Incorrect.' });
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ unexpected: true }) });
    assert.deepEqual(await auth.register({ username: 'Alice', password: 'password1' }), { ok: false, statusCode: 200, message: 'Invalid authentication response' });
    global.fetch = async () => { throw new Error('offline'); };
    await assert.rejects(auth.login({ username: 'Alice', password: 'password1' }), /offline/);
  } finally {
    global.fetch = originalFetch;
    if (originalEndpoint === undefined) delete process.env.AZURE_FUNCTIONS_ENDPOINT; else process.env.AZURE_FUNCTIONS_ENDPOINT = originalEndpoint;
    if (originalKey === undefined) delete process.env.AZURE_FUNCTION_API_KEY; else process.env.AZURE_FUNCTION_API_KEY = originalKey;
  }
});

test('logging in adds a player and publishes the lobby', async () => {
  const originalLogin = auth.login;
  auth.login = async () => ({ ok: true });
  const io = new EventEmitter();
  const socket = new EventEmitter();
  socket.id = 'one';
  socket.data = {};
  io.sockets = { sockets: new Map([[socket.id, socket]]) };
  const updates = [];
  io.on('game:state', state => updates.push(state));
  attachGame(io);
  try {
    io.emit('connection', socket);
    const result = await new Promise(resolve => socket.emit('auth:login', { username: 'Alice' }, resolve));
    assert.equal(result.ok, true);
    assert.deepEqual(updates.at(-1).players, ['Alice']);
  } finally {
    auth.login = originalLogin;
  }
});
