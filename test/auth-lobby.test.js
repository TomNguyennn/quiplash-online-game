const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const auth = require('../server/src/modules/auth-service');
const attachGame = require('../server/main');

test('auth service reads API results without a backend key', async () => {
  const originalFetch = global.fetch;
  const originalEndpoint = process.env.BACKEND;
  const originalAzureEndpoint = process.env.AZURE_FUNCTIONS_ENDPOINT;
  process.env.BACKEND = 'http://localhost:8181/';
  process.env.AZURE_FUNCTIONS_ENDPOINT = 'http://localhost:8181/';
  global.fetch = async (url, options) => {
    assert.equal(url, 'http://localhost:8181/player/login');
    assert.equal(Object.hasOwn(options.headers, 'x-functions-key'), false);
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
    if (originalEndpoint === undefined) delete process.env.BACKEND; else process.env.BACKEND = originalEndpoint;
    if (originalAzureEndpoint === undefined) delete process.env.AZURE_FUNCTIONS_ENDPOINT;
    else process.env.AZURE_FUNCTIONS_ENDPOINT = originalAzureEndpoint;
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
