const assert = require('node:assert/strict');
const { test } = require('node:test');
const server = require('../app');

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url.replace('http:', 'ws:') + '/socket.io/?EIO=4&transport=websocket');
    socket.addEventListener('error', reject);
    socket.addEventListener('message', ({ data }) => {
      if (data.startsWith('0')) socket.send('40');
      if (data.startsWith('40')) resolve(socket);
    });
  });
}

test('serves the chat page and broadcasts valid messages', async () => {
  await new Promise(resolve => server.listen(0, resolve));
  const url = `http://localhost:${server.address().port}`;
  let a;
  let b;

  try {
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Make them laugh/);
    const client = await fetch(`${url}/static/game.js`);
    assert.equal(client.status, 200);
    assert.match(await client.text(), /socket\.on\('chat'/);

    [a, b] = await Promise.all([connect(url), connect(url)]);
    const received = new Promise(resolve => b.addEventListener('message', ({ data }) => {
      if (data.startsWith('42')) resolve(JSON.parse(data.slice(2))[1]);
    }, { once: true }));
    a.send('42["chat","Hello"]');
    assert.equal(await received, 'Hello');

  } finally {
    a?.close();
    b?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
