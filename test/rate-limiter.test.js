'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRateLimiter, enforceRateLimit, rateLimitKey } = require('../server/src/modules/rate-limiter');

test('shared limiter increments atomically and returns its retry window', async () => {
  const calls = [];
  const redis = {
    async eval(script, options) {
      calls.push({ script, options });
      return [6, 12000];
    },
    async del(key) { calls.push({ deleted: key }); },
  };
  const limiter = createRateLimiter(redis);
  const result = await limiter('account-key', { limit: 5, windowMs: 900000 });

  assert.equal(result.allowed, false);
  assert.equal(result.remaining, 0);
  assert.equal(result.retryAfterMs, 12000);
  assert.match(calls[0].script, /redis\.call\('INCR'/);
  assert.match(calls[0].script, /redis\.call\('PEXPIRE'/);
  assert.deepEqual(calls[0].options, {
    keys: ['quiplash:rate:account-key'], arguments: ['900000'],
  });
});

test('login account failures can be checked and reset without exposing account values', async () => {
  const calls = [];
  const limiter = createRateLimiter({
    async eval(script, options) { calls.push({ script, options }); return [4, 5000]; },
    async del(key) { calls.push({ deleted: key }); },
  });
  const key = rateLimitKey('login-account', 'alice@example.test');

  const check = await limiter.check(key, { limit: 5, windowMs: 900000 });
  await limiter.reset(key);

  assert.equal(check.allowed, true);
  assert.match(calls[0].script, /redis\.call\('GET'/);
  assert.equal(calls[0].options.keys[0], `quiplash:rate:${key}`);
  assert.ok(!calls[0].options.keys[0].includes('alice'));
  assert.equal(calls[1].deleted, `quiplash:rate:${key}`);
});

test('HTTP limiter returns 429 with Retry-After and safe telemetry when the shared bucket is exhausted', async context => {
  let status;
  let telemetry;
  context.mock.method(console, 'info', value => { telemetry = JSON.parse(value); });
  const response = {
    headers: {},
    set(name, value) { this.headers[name] = value; },
    status(value) { status = value; return this; },
    json(value) { this.body = value; return this; },
  };

  const allowed = await enforceRateLimit(async () => ({
    allowed: false, retryAfterMs: 61000,
  }), 'join-key', { limit: 10, windowMs: 60000 }, response);

  assert.equal(allowed, false);
  assert.equal(status, 429);
  assert.equal(response.headers['Retry-After'], '61');
  assert.equal(telemetry.event, 'rate_limit');
  assert.equal(telemetry.outcome, 'throttled');
  assert.equal('key' in telemetry, false);
});
