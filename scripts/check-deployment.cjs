'use strict';

const assert = require('node:assert/strict');
const WebSocket = require('ws');
const baseUrl = 'https://comp3207-quiplash-516020.nw.r.appspot.com';

async function checkPages() {
  for (const path of ['/', '/static/game.js', '/static/main.css']) {
    const response = await fetch(baseUrl + path, { signal: AbortSignal.timeout(30000) });
    assert.equal(response.status, 200, path);
    console.log(`${path}: HTTP 200`);
  }
}

function checkSocket(origin, expectedStatus = 101) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(baseUrl.replace('https:', 'wss:') + '/socket.io/?EIO=4&transport=websocket', {
      headers: { Origin: origin },
    });
    const timeout = setTimeout(() => finish(new Error('Socket.IO handshake timed out')), 30000);
    function finish(error) {
      clearTimeout(timeout);
      socket.close();
      if (error) reject(error);
      else resolve();
    }
    socket.on('unexpected-response', (_request, response) => {
      finish(response.statusCode === expectedStatus ? null : new Error(`Expected HTTP ${expectedStatus}; received ${response.statusCode}`));
    });
    socket.on('error', error => {
      finish(new Error(`WebSocket connection failed: ${error.message}`));
    });
    socket.on('open', () => {
      if (expectedStatus !== 101) finish(new Error(`Expected HTTP ${expectedStatus}; origin was accepted`));
    });
    socket.on('message', data => {
      if (data.toString().startsWith('0')) socket.send('40');
      if (data.toString().startsWith('40')) finish();
    });
  });
}

async function main() {
  await checkPages();
  await checkSocket(new URL(baseUrl).origin);
  await checkSocket('https://invalid.example', 400);
  console.log('Allowed and rejected Socket.IO Origin checks passed.');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
