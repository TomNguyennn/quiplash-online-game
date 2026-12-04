const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const attachGame = require('../server/main');
const auth = require('../server/src/modules/auth-service');
const prompts = require('../server/src/modules/prompt-service');
const ai = require('../server/src/modules/ai-prompt-service');

function send(socket, event, payload) {
  return new Promise(resolve => socket.emit(event, payload, resolve));
}

test('only the host can generate prompts and overlapping transitions remain locked', async () => {
  const original = { login: auth.login, submit: prompts.submitPrompt, get: prompts.getPrompts, generate: ai.generatePrompts };
  let release;
  let entered;
  const pending = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  auth.login = async () => ({ ok: true });
  prompts.submitPrompt = async () => ({ ok: true });
  prompts.getPrompts = async () => [{ texts: [{ language: 'en', text: 'A past question' }] }];
  ai.generatePrompts = async () => {
    entered();
    await pending;
    return { ok: true, prompts: [{ text: 'An AI question', source: 'ai' }] };
  };
  const io = new EventEmitter();
  io.sockets = { sockets: new Map() };
  const updates = [];
  io.on('game:state', state => updates.push(state));
  attachGame(io);
  try {
    const sockets = [];
    for (const username of ['Alice', 'Bob', 'Carol']) {
      const socket = new EventEmitter();
      socket.id = username;
      socket.data = {};
      io.sockets.sockets.set(username, socket);
      io.emit('connection', socket);
      await send(socket, 'auth:login', { username });
      await send(socket, 'prompt:submit', { text: `${username} submitted question`, tags: ['funny'] });
      sockets.push(socket);
    }
    assert.equal((await send(sockets[1], 'game:start', { promptShortageAction: 'generate' })).ok, false);
    const firstStart = send(sockets[0], 'game:start', {});
    await started;
    assert.equal((await send(sockets[0], 'game:advance', {})).statusCode, 409);
    assert.equal((await send(sockets[0], 'game:advance', {})).statusCode, 409);
    release();
    assert.equal((await firstStart).ok, true);
    assert.equal(updates.at(-1).round, 1);
  } finally {
    release();
    auth.login = original.login;
    prompts.submitPrompt = original.submit;
    prompts.getPrompts = original.get;
    ai.generatePrompts = original.generate;
  }
});
