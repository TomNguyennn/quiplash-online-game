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
      socket.on('game:private', value => { socket.privateState = value; });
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
    for (const socket of sockets) {
      for (const prompt of socket.privateState.prompts) {
        assert.equal((await send(socket, 'answer:submit', { promptId: prompt.id, text: 'A funny answer' })).ok, true);
      }
    }
    const voting = updates.at(-1);
    assert.equal(voting.phase, 'voting');
    assert.deepEqual(voting.votingProgress, { cast: 0, eligible: 1 });
    const voter = sockets.find(socket => !voting.prompt.answerers.includes(socket.data.username));
    const payload = { promptId: voting.prompt.id, answerer: voting.prompt.answerers[0] };
    assert.equal((await send(voter, 'vote:submit', { ...payload, promptId: 'wrong-prompt' })).ok, false);
    assert.equal((await send(voter, 'vote:submit', payload)).ok, true);
    assert.deepEqual(updates.at(-1).votingProgress, { cast: 1, eligible: 1 });
    assert.equal(voter.privateState.hasVoted, true);
    assert.equal((await send(voter, 'vote:submit', payload)).ok, false);
    assert.equal(updates.at(-1).prompt.answers.some(answer => 'votes' in answer), false);
  } finally {
    release();
    auth.login = original.login;
    prompts.submitPrompt = original.submit;
    prompts.getPrompts = original.get;
    ai.generatePrompts = original.generate;
  }
});
