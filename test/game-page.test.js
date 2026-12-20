const assert = require('node:assert/strict');
const { test } = require('node:test');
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
    assert.equal((await fetch(base + '/static/assets/Screenshot%202026-12-04%20045433.png')).status, 200);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
