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
    async revoke(id) { records.get(id).revoked = true; },
  };
  return { service: createSessionService({ store, secret, now: () => time }), secret,
    advance(seconds) { time += seconds; } };
}

test('sessions retain stable identity and revocation invalidates an issued JWT', async () => {
  const { service } = fixture();
  const { token } = await service.create({ id: 'player-id', username: 'Alice' });
  assert.equal((await service.authenticate(token)).playerId, 'player-id');
  await service.revoke(token);
  await assert.rejects(service.authenticate(token), { statusCode: 401 });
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
    ({ token } = await service.refresh(token));
    advance(600);
  }
  await assert.rejects(service.authenticate(token), { statusCode: 401 });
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
