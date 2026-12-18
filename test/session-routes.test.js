const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createSessionRoutes } = require('../server/src/modules/session-routes');
const { createSessionService } = require('../server/src/modules/session-service');

async function fixture(context) {
  const records = new Map();
  const sessions = createSessionService({ secret: 'a'.repeat(32), store: {
    async create(value) { records.set(value.id, { ...value }); },
    async find(id) { return records.get(id); },
    async revoke(id) { records.get(id).revoked = true; },
  } });
  const app = express();
  const server = app.listen(0);
  await new Promise(resolve => server.on('listening', resolve));
  context.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://localhost:${server.address().port}`;
  const auth = {
    async login() { return { ok: true, player: { id: 'player-id', username: 'Alice' } }; },
    async register() { return { ok: true }; },
  };
  app.use('/auth', createSessionRoutes({ auth, sessions, origin }));
  return { origin, headers: { Origin: origin, 'X-Quiplash-Request': '1', 'Content-Type': 'application/json' } };
}

test('HTTP login creates an HttpOnly cookie; logout revokes it', async context => {
  const { origin, headers } = await fixture(context);
  const login = await fetch(origin + '/auth/login', { method: 'POST', headers, body: '{}' });
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.deepEqual(await login.json(), { ok: true, username: 'Alice' });
  const authenticatedHeaders = { ...headers, Cookie: cookie.split(';')[0] };
  assert.equal((await fetch(origin + '/auth/session', { headers: authenticatedHeaders })).status, 200);
  assert.equal((await fetch(origin + '/auth/logout', { method: 'POST', headers: authenticatedHeaders })).status, 200);
  assert.equal((await fetch(origin + '/auth/session', { headers: authenticatedHeaders })).status, 401);
});

test('cross-origin login is rejected before issuing a cookie', async context => {
  const { origin, headers } = await fixture(context);
  const response = await fetch(origin + '/auth/login', {
    method: 'POST', headers: { ...headers, Origin: 'https://attacker.example' }, body: '{}',
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get('set-cookie'), null);
});

test('HTTP mutations require the CSRF request header', async context => {
  const { origin } = await fixture(context);
  const response = await fetch(origin + '/auth/logout', { method: 'POST', headers: { Origin: origin } });
  assert.equal(response.status, 403);
});
