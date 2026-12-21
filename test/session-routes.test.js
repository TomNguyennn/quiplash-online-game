const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createSessionRoutes } = require('../server/src/modules/session-routes');
const { createSessionService } = require('../server/src/modules/session-service');

async function fixture(context, rateLimiter) {
  const records = new Map();
  const sessions = createSessionService({ secret: 'a'.repeat(32), store: {
    async create(value) { records.set(value.id, { ...value }); },
    async find(id) { return records.get(id); },
    async recordRefresh(id, operationId, issuedAt) {
      const session = records.get(id);
      session.refreshOperations ||= {};
      return session.refreshOperations[operationId] ||= issuedAt;
    },
    async revokeWithOperation(id, operationId) {
      const session = records.get(id);
      if (session.revoked && session.logoutOperationId !== operationId) {
        throw Object.assign(new Error('Different logout key'), { statusCode: 409 });
      }
      session.revoked = true;
      session.logoutOperationId = operationId;
    },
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
  app.use('/auth', createSessionRoutes({ auth, sessions, origin, rateLimiter }));
  return { origin, auth,
    headers: { Origin: origin, 'X-Quiplash-Request': '1', 'Content-Type': 'application/json' } };
}

test('HTTP login creates an HttpOnly cookie; logout revokes it', async context => {
  const { origin, headers } = await fixture(context);
  const login = await fetch(origin + '/auth/login', {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': 'login-operation-0001' }, body: '{}',
  });
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.deepEqual(await login.json(), { ok: true, username: 'Alice' });
  const authenticatedHeaders = { ...headers, Cookie: cookie.split(';')[0] };
  assert.equal((await fetch(origin + '/auth/session', { headers: authenticatedHeaders })).status, 200);
  assert.equal((await fetch(origin + '/auth/logout', { method: 'POST',
    headers: { ...authenticatedHeaders, 'Idempotency-Key': 'logout-operation-0001' } })).status, 200);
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

test('registration requires and forwards its idempotency key', async context => {
  const { origin, headers } = await fixture(context);
  const loginWithoutKey = await fetch(origin + '/auth/login', {
    method: 'POST', headers, body: JSON.stringify({ username: 'Alice', password: 'password1' }),
  });
  assert.equal(loginWithoutKey.status, 400);
  const missing = await fetch(origin + '/auth/register', {
    method: 'POST', headers, body: JSON.stringify({ username: 'Alice', password: 'password1' }),
  });
  assert.equal(missing.status, 400);

  const response = await fetch(origin + '/auth/register', {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': 'register-operation-0001' },
    body: JSON.stringify({ username: 'Alice', password: 'password1' }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('refresh and logout require idempotency keys', async context => {
  const { origin, headers } = await fixture(context);
  const login = await fetch(origin + '/auth/login', {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': 'login-operation-0001' }, body: '{}',
  });
  const authenticatedHeaders = { ...headers, Cookie: login.headers.get('set-cookie').split(';')[0] };

  assert.equal((await fetch(origin + '/auth/refresh', {
    method: 'POST', headers: authenticatedHeaders,
  })).status, 400);
  assert.equal((await fetch(origin + '/auth/logout', {
    method: 'POST', headers: authenticatedHeaders,
  })).status, 400);
  const refresh = await fetch(origin + '/auth/refresh', {
    method: 'POST', headers: { ...authenticatedHeaders, 'Idempotency-Key': 'refresh-operation-0001' },
  });
  assert.equal(refresh.status, 200);
  const retry = await fetch(origin + '/auth/refresh', {
    method: 'POST', headers: { ...authenticatedHeaders, 'Idempotency-Key': 'refresh-operation-0001' },
  });
  assert.equal(retry.headers.get('set-cookie'), refresh.headers.get('set-cookie'));
  const logoutHeaders = { ...authenticatedHeaders, 'Idempotency-Key': 'logout-operation-0001' };
  assert.equal((await fetch(origin + '/auth/logout', { method: 'POST', headers: logoutHeaders })).status, 200);
  assert.equal((await fetch(origin + '/auth/logout', { method: 'POST', headers: logoutHeaders })).status, 200);
  assert.equal((await fetch(origin + '/auth/logout', { method: 'POST', headers: {
    ...authenticatedHeaders, 'Idempotency-Key': 'logout-operation-0002',
  } })).status, 409);
});

test('login applies the shared per-IP limit before checking credentials', async context => {
  let loginCalls = 0;
  const rateLimiter = async () => ({ allowed: false, retryAfterMs: 30000 });
  const { origin, headers, auth } = await fixture(context, rateLimiter);
  auth.login = async () => { loginCalls += 1; return { ok: false }; };

  const response = await fetch(origin + '/auth/login', {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': 'login-operation-0001' },
    body: JSON.stringify({ username: 'Alice', password: 'password1' }),
  });

  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '30');
  assert.equal(loginCalls, 0);
});

test('HTTP mutations require the CSRF request header', async context => {
  const { origin } = await fixture(context);
  const response = await fetch(origin + '/auth/logout', { method: 'POST', headers: { Origin: origin } });
  assert.equal(response.status, 403);
});
