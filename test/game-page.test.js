const assert = require('node:assert/strict');
const { test } = require('node:test');
const server = require('../app');
test('serves the branded game without shared display or chat', async () => {
  await new Promise(resolve => server.listen(0, resolve));
  const base = 'http://localhost:' + server.address().port;
  try {
    const html = await (await fetch(base)).text();
    assert.ok(html.includes('<title>Quiplash by Tom</title>'));
    assert.doesNotMatch(html, /chat-box|display-link/);
    assert.equal((await fetch(base + '/display')).status, 404);
    assert.equal((await fetch(base + '/static/assets/Screenshot%202026-12-04%20045433.png')).status, 200);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
