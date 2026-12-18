'use strict';

const express = require('express');
const { parseCookie } = require('cookie');
const { ACCESS_SECONDS } = require('./session-service');
const COOKIE_NAME = 'quiplash_session';

function readSessionToken(request) {
  return parseCookie(request.headers.cookie || '')[COOKIE_NAME];
}

function createSessionRoutes({ auth, sessions, origin }) {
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
        const status = error.statusCode === 401 ? 401 : 503;
        response.status(status).json({ ok: false, message: status === 401
          ? 'Session expired. Log in again.' : 'Authentication service unavailable. Please retry.' });
      }
    };
  }

  function sendSession(response, result) {
    response.cookie(COOKIE_NAME, result.token, cookieOptions);
    response.json({ ok: true, username: result.session.username });
  }

  router.post('/register', handle(async (request, response) => {
    response.json(await auth.register(request.body));
  }));
  router.post('/login', handle(async (request, response) => {
    const result = await auth.login(request.body);
    if (!result.ok) return response.status(401).json(result);
    sendSession(response, await sessions.create(result.player));
  }));
  router.get('/session', handle(async (request, response) => {
    const session = await sessions.authenticate(readSessionToken(request));
    response.json({ ok: true, username: session.username });
  }));
  router.post('/refresh', handle(async (request, response) => {
    sendSession(response, await sessions.refresh(readSessionToken(request)));
  }));
  router.post('/logout', handle(async (request, response) => {
    try { await sessions.revoke(readSessionToken(request)); }
    catch (error) { if (error.statusCode !== 401) throw error; }
    response.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: undefined });
    response.json({ ok: true });
  }));
  return router;
}

module.exports = { createSessionRoutes, readSessionToken };
