'use strict';

const assert = require('node:assert/strict');
const baseUrl = 'https://comp3207-quiplash-516020.nw.r.appspot.com';

async function checkPages() {
  for (const path of ['/', '/display', '/static/game.js', '/static/main.css']) {
    const response = await fetch(baseUrl + path, { signal: AbortSignal.timeout(30000) });
    assert.equal(response.status, 200, path);
    console.log(`${path}: HTTP 200`);
  }
}

function checkSocket() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(baseUrl.replace('https:', 'wss:') + '/socket.io/?EIO=4&transport=websocket');
    const timeout = setTimeout(() => finish(new Error('Socket.IO handshake timed out')), 30000);
    function finish(error) {
      clearTimeout(timeout);
      socket.close();
      if (error) reject(error);
      else resolve();
    }
    socket.addEventListener('error', () => finish(new Error('WebSocket connection failed')));
    socket.addEventListener('message', ({ data }) => {
      if (data.startsWith('0')) socket.send('40');
      if (data.startsWith('40')) finish();
    });
  });
}

async function main() {
  await checkPages();
  await checkSocket();
  console.log('Secure Socket.IO handshake passed.');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
