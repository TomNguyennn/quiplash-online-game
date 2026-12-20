'use strict';

const express = require('express');
const { parseCookie } = require('cookie');
const { ACCESS_SECONDS } = require('./session-service');
const { createGameOperation, validateKey } = require('./idempotency');
const { enforceRateLimit, checkRateLimit, rateLimitKey, rateLimitResponse, RATE_LIMITS } = require('./rate-limiter');
const telemetry = require('./telemetry');
const COOKIE_NAME = 'quiplash_session';

function readSessionToken(request) {
  return parseCookie(request.headers.cookie || '')[COOKIE_NAME];
}

function createSessionRoutes({ auth, sessions, origin, rateLimiter }) {
  const router = express.Router();
  const expectedOrigin = new URL(origin).origin;
  const cookieOptions = {
    httpOnly: true, secure: expectedOrigin.startsWith('https:'),
    sameSite: 'lax', path: '/', maxAge: ACCESS_SECONDS * 1000,
  };
  router.use((request, response, next) => {
    response.set('Cache-Control', 'no-store');
    if (request.method !== 'GET' &&
        (request.headers.origin !== expectedOrigin || request.headers['x-quiplash-request'] !== '1')) {
      return response.status(403).json({ ok: false, message: 'Request origin rejected.' });
    }
    next();
  });
  router.use(express.json({ limit: '8kb' }));

  function handle(action) {
    return async (request, response) => {
      try { await action(request, response); }
      catch (error) {
        const status = [400, 409, 410].includes(error.statusCode)
          ? error.statusCode : error.statusCode === 401 ? 401 : 503;
        response.status(status).json({ ok: false, message: status === 401
          ? 'Session expired. Log in again.' : status === 409
            ? error.message : 'Authentication service unavailable. Please retry.' });
      }
    };
  }

  function sendSession(response, result) {
    response.cookie(COOKIE_NAME, result.token, cookieOptions);
    response.json({ ok: true, username: result.session.username });
  }

  router.post('/register', handle(async (request, response) => {
    const idempotencyKey = request.headers['idempotency-key'];
    if (!validateKey(idempotencyKey)) {
      return response.status(400).json({ ok: false, message: 'A valid Idempotency-Key is required.' });
    }
    response.json(await auth.register(request.body, idempotencyKey));
  }));
  router.post('/login', handle(async (request, response) => {
    const idempotencyKey = request.headers['idempotency-key'];
    if (!validateKey(idempotencyKey)) {
      return response.status(400).json({ ok: false, message: 'A valid Idempotency-Key is required.' });
    }
    const username = typeof request.body?.username === 'string'
      ? request.body.username.trim().normalize('NFKC').toLowerCase() : '';
    if (!await enforceRateLimit(rateLimiter,
      rateLimitKey('login-ip', request.ip || request.socket.remoteAddress || 'unknown'),
      RATE_LIMITS.loginIp, response)) return;
    const accountKey = rateLimitKey('login-account', username);
    if (!await checkRateLimit(rateLimiter, accountKey, RATE_LIMITS.loginAccount, response)) return;
    const result = await auth.login(request.body);
    if (!result.ok) {
      telemetry.record('authentication', {
        operation: 'login', outcome: 'failure', statusCode: result.statusCode || 401,
      });
      if (!await enforceRateLimit(rateLimiter, accountKey, RATE_LIMITS.loginAccount, response)) return;
      return response.status(401).json(result);
    }
    telemetry.record('authentication', { operation: 'login', outcome: 'success', statusCode: 200 });
    if (rateLimiter?.reset) await rateLimiter.reset(accountKey);
    const operation = createGameOperation('login', 'session:create', idempotencyKey, {
      username: result.player.username.toLowerCase(),
    });
    sendSession(response, await sessions.create(result.player, operation.id));
  }));
  router.get('/session', handle(async (request, response) => {
    const session = await sessions.authenticate(readSessionToken(request));
    response.json({ ok: true, username: session.username });
  }));
  router.post('/refresh', handle(async (request, response) => {
    if (!validateKey(request.headers['idempotency-key'])) {
      return response.status(400).json({ ok: false, message: 'A valid Idempotency-Key is required.' });
    }
    sendSession(response, await sessions.refresh(readSessionToken(request), request.headers['idempotency-key']));
  }));
  router.post('/logout', handle(async (request, response) => {
    if (!validateKey(request.headers['idempotency-key'])) {
      return response.status(400).json({ ok: false, message: 'A valid Idempotency-Key is required.' });
    }
    try { await sessions.revoke(readSessionToken(request), request.headers['idempotency-key']); }
    catch (error) { if (error.statusCode !== 401) throw error; }
    response.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: undefined });
    response.json({ ok: true });
  }));
  return router;
}

module.exports = { createSessionRoutes, readSessionToken };
