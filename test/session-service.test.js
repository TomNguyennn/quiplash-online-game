const { test } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createSessionService } = require('../server/src/modules/session-service');

function fixture() {
  const records = new Map();
  let time = 1000;
  const secret = 'a'.repeat(32);
  const store = {
    async create(session) { records.set(session.id, { ...session }); },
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
  };
  return { service: createSessionService({ store, secret, now: () => time }), secret,
    advance(seconds) { time += seconds; } };
}

test('sessions retain stable identity and revocation invalidates an issued JWT', async () => {
  const { service } = fixture();
  const { token } = await service.create({ id: 'player-id', username: 'Alice' });
  assert.equal((await service.authenticate(token)).playerId, 'player-id');
  await service.revoke(token, 'logout-session-key-001');
  await assert.rejects(service.authenticate(token), { statusCode: 401 });
});

test('repeated login creation with the same operation ID reuses one session', async () => {
  const records = new Map();
  let creates = 0;
  const service = createSessionService({ secret: 'a'.repeat(32), store: {
    async create(session) {
      creates += 1;
      if (records.has(session.id)) throw Object.assign(new Error('Conflict'), { code: 409 });
      records.set(session.id, session);
    },
    async find(id) { return records.get(id); },
  } });

  const first = await service.create({ id: 'player-1', username: 'Alice' }, 'login-operation-1');
  const retry = await service.create({ id: 'player-1', username: 'Alice' }, 'login-operation-1');

  assert.equal(retry.session.id, first.session.id);
  assert.equal(retry.token, first.token);
  assert.equal(creates, 2);
  assert.equal(records.size, 1);
});

test('access tokens expire at fifteen minutes', async () => {
  const { service, advance } = fixture();
  const { token } = await service.create({ id: 'player-id', username: 'Alice' });
  advance(900);
  await assert.rejects(service.authenticate(token), { statusCode: 401 });
});

test('refresh does not extend the absolute session lifetime', async () => {
  const { service, advance } = fixture();
  let { token } = await service.create({ id: 'player-id', username: 'Alice' });
  for (let elapsed = 0; elapsed < 86400; elapsed += 600) {
    ({ token } = await service.refresh(token, `refresh-session-key-${elapsed}`));
    advance(600);
  }
  await assert.rejects(service.authenticate(token), { statusCode: 401 });
});

test('refresh replays the issued token and logout replays only its own key', async () => {
  const { service, advance } = fixture();
  const { token } = await service.create({ id: 'player-id', username: 'Alice' });
  const refreshed = await service.refresh(token, 'refresh-session-key-001');
  advance(10);
  assert.equal((await service.refresh(token, 'refresh-session-key-001')).token, refreshed.token);
  await service.revoke(token, 'logout-session-key-001');
  await service.revoke(token, 'logout-session-key-001');
  await assert.rejects(service.revoke(token, 'logout-session-key-002'),
    error => error.statusCode === 409);
});

test('tokens with another algorithm are rejected even with the right secret', async () => {
  const { service, secret } = fixture();
  const token = jwt.sign({ sid: 'session', sub: 'player' }, secret, { algorithm: 'HS384' });
  await assert.rejects(service.authenticate(token), { statusCode: 401 });
});

test('storage outages propagate instead of appearing as invalid credentials', async () => {
  const store = { async create() { throw new Error('Storage unavailable'); } };
  const service = createSessionService({ store, secret: 'a'.repeat(32) });
  await assert.rejects(service.create({ id: 'player-id', username: 'Alice' }), /Storage unavailable/);
});
