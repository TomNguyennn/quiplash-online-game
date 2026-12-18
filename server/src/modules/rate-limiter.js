'use strict';

const INCREMENT_WITH_EXPIRY = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('PTTL', KEYS[1])}
`;

function createRateLimiter(redis, { prefix = 'quiplash:rate:' } = {}) {
  return async function consume(key, { limit, windowMs }) {
    const [count, retryAfterMs] = await redis.eval(INCREMENT_WITH_EXPIRY, {
      keys: [prefix + key], arguments: [String(windowMs)],
    });
    return { allowed: count <= limit, remaining: Math.max(0, limit - count),
      retryAfterMs: Math.max(0, retryAfterMs) };
  };
}

function rateLimitResponse(response, result) {
  response.set('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
  return response.status(429).json({ ok: false, message: 'Too many requests. Please retry later.' });
}

module.exports = { createRateLimiter, rateLimitResponse };
