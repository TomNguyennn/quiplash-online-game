const assert = require('node:assert/strict');
const { test } = require('node:test');
const WebSocket = require('ws');
const server = require('../app');
test('serves the branded game and separate shared display', async () => {
  await new Promise(resolve => server.listen(0, resolve));
  const base = 'http://localhost:' + server.address().port;
  try {
    const health = await fetch(base + '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    const html = await (await fetch(base)).text();
    assert.ok(html.includes('<title>Quiplash by Tom</title>'));
    assert.doesNotMatch(html, /chat-box|display-link/);
    const gameScript = await (await fetch(base + '/static/game.js')).text();
    assert.match(gameScript, /io\(\{ transports: \['websocket'\] \}\)/);
    assert.match(gameScript, /pendingOperations/);
    assert.match(gameScript, /game:operation:status/);
    assert.match(gameScript, /pending-round-operation/);
    assert.match(gameScript, /resumeRoundOperation/);
    assert.match(gameScript, /recoveryPending/);
    assert.match(html, /Restoring your session and room/);
    assert.match(html, /Saving prompt/);
    assert.match(html, /Saving answer/);
    const display = await fetch(base + '/display');
    assert.equal(display.status, 200);
    assert.match(await display.text(), /\/static\/display.js/);
    const displayScript = await (await fetch(base + '/static/display.js')).text();
    assert.match(displayScript, /io\('\/display', \{ transports: \['websocket'\] \}\)/);
    assert.match(displayScript, /displaySocket\.on\('connect', \(\) => displayApp\.rejoinRoom\(\)\)/);
    assert.match(displayScript, /timeout\(10000\)/);
    assert.match(gameScript, /signal: AbortSignal\.timeout\(10000\)/);
    assert.match(gameScript, /callback\(response\)/);
    assert.equal((await fetch(base + '/static/assets/Screenshot%202026-12-04%20045433.png')).status, 200);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('game and display namespaces connect over WebSocket', async () => {
  await new Promise(resolve => server.listen(0, resolve));
  const sockets = [];
  try {
    for (const namespace of ['/', '/display']) {
      const socket = new WebSocket(`ws://localhost:${server.address().port}/socket.io/?EIO=4&transport=websocket`, {
        headers: { Origin: process.env.APP_ORIGIN },
      });
      sockets.push(socket);
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`${namespace} connection timed out`)), 2000);
        socket.on('error', reject);
        socket.on('message', message => {
          if (message.toString().startsWith('0')) socket.send(`40${namespace === '/' ? '' : namespace + ','}`);
          if (message.toString().startsWith(`40${namespace === '/' ? '' : namespace + ','}`)) {
            clearTimeout(timeout);
            resolve();
          }
        });
      });
    }
    const rejectedSocket = new WebSocket(`ws://localhost:${server.address().port}/socket.io/?EIO=4&transport=websocket`, {
      headers: { Origin: 'https://invalid.example' },
    });
    await new Promise((resolve, reject) => {
      rejectedSocket.on('unexpected-response', (_request, response) => {
        assert.notEqual(response.statusCode, 101);
        resolve();
      });
      rejectedSocket.on('error', resolve);
      rejectedSocket.on('open', () => reject(new Error('Socket.IO accepted an untrusted Origin')));
    });
    rejectedSocket.close();
    sockets.push(rejectedSocket);
  } finally {
    sockets.forEach(socket => socket.close());
    await new Promise(resolve => server.close(resolve));
  }
});
