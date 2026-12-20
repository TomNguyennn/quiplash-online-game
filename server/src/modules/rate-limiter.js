'use strict';

const { createHash } = require('node:crypto');
const telemetry = require('./telemetry');

const INCREMENT_WITH_EXPIRY = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('PTTL', KEYS[1])}
`;
const READ_COUNT = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
return {count, redis.call('PTTL', KEYS[1])}
`;

function createRateLimiter(redis, { prefix = 'quiplash:rate:' } = {}) {
  async function consume(key, { limit, windowMs }) {
    const [count, retryAfterMs] = await redis.eval(INCREMENT_WITH_EXPIRY, {
      keys: [prefix + key], arguments: [String(windowMs)],
    });
    return { allowed: count <= limit, remaining: Math.max(0, limit - count),
      retryAfterMs: Math.max(0, retryAfterMs) };
  }
  consume.check = async function check(key, { limit }) {
    const [count, retryAfterMs] = await redis.eval(READ_COUNT, { keys: [prefix + key], arguments: [] });
    return { allowed: count < limit, remaining: Math.max(0, limit - count),
      retryAfterMs: Math.max(0, retryAfterMs) };
  };
  consume.reset = key => redis.del(prefix + key);
  return consume;
}

function rateLimitResponse(response, result) {
  telemetry.record('rate_limit', {
    operation: 'http_request', outcome: 'throttled', statusCode: 429,
    retryAfterMs: result.retryAfterMs,
  });
  response.set('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
  return response.status(429).json({ ok: false, message: 'Too many requests. Please retry later.' });
}

function rateLimitKey(...parts) {
  return createHash('sha256').update(parts.join(':')).digest('hex');
}

async function enforceRateLimit(limiter, key, policy, response) {
  if (!limiter) return true;
  const result = await limiter(key, policy);
  if (result.allowed) return true;
  rateLimitResponse(response, result);
  return false;
}

async function checkRateLimit(limiter, key, policy, response) {
  if (!limiter?.check) return true;
  const result = await limiter.check(key, policy);
  if (result.allowed) return true;
  rateLimitResponse(response, result);
  return false;
}

function readLimit(value, fallback) {
  const limit = Number.parseInt(value, 10);
  return Number.isSafeInteger(limit) && limit > 0 ? limit : fallback;
}

const MINUTE_MS = 60 * 1000;
const RATE_LIMITS = Object.freeze({
  loginAccount: { limit: readLimit(process.env.LOGIN_ACCOUNT_LIMIT, 5), windowMs: 15 * MINUTE_MS },
  loginIp: { limit: readLimit(process.env.LOGIN_IP_LIMIT, 30), windowMs: 15 * MINUTE_MS },
  roomJoin: { limit: readLimit(process.env.ROOM_JOIN_LIMIT, 10), windowMs: MINUTE_MS },
  gameCommand: { limit: readLimit(process.env.GAME_COMMAND_LIMIT, 60), windowMs: MINUTE_MS },
});

module.exports = {
  createRateLimiter, enforceRateLimit, checkRateLimit, rateLimitKey,
  rateLimitResponse, RATE_LIMITS,
};
