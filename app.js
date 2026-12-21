'use strict';

require('dotenv').config();

//Set up express
const express = require('express');
const app = express();
app.set('trust proxy', 'loopback');
const { configureSessions } = require('./server/src/modules/session-config');
const { createSessionRoutes, readSessionToken } = require('./server/src/modules/session-routes');
const { createRoomRoutes } = require('./server/src/modules/room-routes');
const { createRateLimiter, rateLimitKey, RATE_LIMITS } = require('./server/src/modules/rate-limiter');
const telemetry = require('./server/src/modules/telemetry');
const configuration = configureSessions();
let rateLimiter;
let pubClient;
let subClient;
let redisReady = Promise.resolve();
if (process.env.REDIS_URL) {
  const { createClient } = require('redis');
  pubClient = createClient({ url: process.env.REDIS_URL });
  pubClient.on('error', error => console.error('Redis rate limiter error:', error.message));
  rateLimiter = createRateLimiter(pubClient);
  subClient = pubClient.duplicate();
  subClient.on('error', error => console.error('Redis Socket.IO adapter error:', error.message));
} else if (process.env.NODE_ENV === 'production') {
  throw new Error('REDIS_URL is required in production for shared rate limits and Socket.IO broadcasts.');
}
app.use('/auth', createSessionRoutes({ ...configuration, auth: require('./server/src/modules/auth-service'), rateLimiter }));
app.use('/rooms', createRoomRoutes({ ...configuration, rateLimiter }));
app.get('/healthz', (_request, response) => response.status(
  pubClient && (!pubClient.isReady || !subClient.isReady) ? 503 : 200,
).json({ ok: !pubClient || pubClient.isReady && subClient.isReady }));

//Setup socket.io
const server = require('http').Server(app);
let roomCleanupTimer;
server.on('close', () => clearInterval(roomCleanupTimer));
const io = require('socket.io')(server, {
  transports: ['websocket'],
  allowRequest: (request, callback) => callback(null, request.headers.origin === configuration.origin),
});
if (pubClient) {
  const { createAdapter } = require('@socket.io/redis-adapter');
  redisReady = Promise.all([pubClient.connect(), subClient.connect()]).then(() => {
    io.adapter(createAdapter(pubClient, subClient));
  });
  server.on('close', () => Promise.allSettled([pubClient.quit(), subClient.quit()]));
}
io.use((socket, next) => {
  socket.use(async (packet, proceed) => {
    let session;
    try {
      session = await configuration.sessions.authenticate(readSessionToken(socket.request));
    } catch {
      const acknowledge = packet[packet.length - 1];
      if (typeof acknowledge === 'function') acknowledge({ ok: false, statusCode: 401, message: 'Log in again.' });
      return;
    }
    socket.data.session = session;
    try {
      if (rateLimiter) {
        const joiningRoom = packet[0] === 'game:room:join';
        const result = await rateLimiter(rateLimitKey(
          joiningRoom ? 'room-join' : 'game-command', session.id,
        ), joiningRoom ? RATE_LIMITS.roomJoin : RATE_LIMITS.gameCommand);
        if (!result.allowed) {
          telemetry.record('rate_limit', {
            operation: joiningRoom ? 'room_join' : 'game_command', outcome: 'throttled',
            statusCode: 429, retryAfterMs: result.retryAfterMs,
          });
          const acknowledge = packet[packet.length - 1];
          if (typeof acknowledge === 'function') {
            acknowledge({ ok: false, statusCode: 429,
              retryAfter: Math.ceil(result.retryAfterMs / 1000),
              message: 'Too many game commands. Please retry later.' });
            return;
          }
          return proceed(new Error('Too many game commands. Please retry later.'));
        }
      }
    } catch {
      const acknowledge = packet[packet.length - 1];
      if (typeof acknowledge === 'function') {
        acknowledge({ ok: false, statusCode: 503, message: 'Shared rate limiting is unavailable. Please retry.' });
      } else {
        return proceed(new Error('Shared rate limiting is unavailable.'));
      }
      return;
    }
    proceed();
  });
  next();
});
io.of('/display').use((socket, next) => {
  socket.use(async (packet, proceed) => {
    if (packet[0] !== 'display:room:join' || !rateLimiter) return proceed();
    try {
      const result = await rateLimiter(rateLimitKey('display-room-join', socket.handshake.address), RATE_LIMITS.roomJoin);
      if (result.allowed) return proceed();
      telemetry.record('rate_limit', {
        operation: 'display_room_join', outcome: 'throttled', statusCode: 429,
        retryAfterMs: result.retryAfterMs,
      });
      const acknowledge = packet[packet.length - 1];
      if (typeof acknowledge === 'function') {
        acknowledge({ ok: false, statusCode: 429, message: 'Too many attempts. Please retry later.' });
      }
    } catch {
      const acknowledge = packet[packet.length - 1];
      if (typeof acknowledge === 'function') {
        acknowledge({ ok: false, statusCode: 503, message: 'Shared rate limiting is unavailable. Please retry.' });
      }
      else proceed(new Error('Shared rate limiting is unavailable.'));
    }
  });
  next();
});
require('./server/main')(io, { sessions: configuration.sessions, rooms: configuration.rooms });
server.on('close', configuration.close);


//Setup static page handling
app.set('view engine', 'ejs');
app.use('/static', express.static('public'));

//Handle client interface on /
app.get('/', (req, res) => {
  res.render('client');
});
app.get('/display', (req, res) => {
  const joinUrl = process.env.JOIN_URL || '';
  if (joinUrl) {
    try {
      if (!['http:', 'https:'].includes(new URL(joinUrl).protocol)) throw new Error('Invalid protocol');
    } catch {
      return res.status(500).send('JOIN_URL must be an absolute HTTP or HTTPS URL.');
    }
  }
  res.render('display', { joinUrl });
});
//Start the server
async function startServer() {
    const port = process.env.PORT || 8080;
    registerShutdownHandlers();
    server.on('error', error => {
        console.error(error.message);
        process.exitCode = 1;
    });
    try {
      await redisReady;
      await configuration.ready();
      server.listen(port, () => {
          cleanExpiredRoomReservations();
          roomCleanupTimer = setInterval(cleanExpiredRoomReservations, 60 * 1000);
          roomCleanupTimer.unref();
          console.log(`Server listening on port ${port}`);
      });
    } catch (error) {
      console.error('Startup dependency check failed; shared Redis or Cosmos persistence is unavailable.');
      console.error(error.message);
      for (const client of [pubClient, subClient]) {
        if (client?.isOpen) client.destroy();
      }
      configuration.close();
      process.exitCode = 1;
    }
}

function registerShutdownHandlers() {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      const shutdownTimeout = setTimeout(() => process.exit(1), 25000);
      shutdownTimeout.unref();
      io.close(() => {
        clearTimeout(shutdownTimeout);
      });
    });
  }
}

function cleanExpiredRoomReservations() {
  configuration.rooms.expireAllReservations()
    .catch(error => console.error('Room cleanup failed:', error.statusCode || 'storage error'));
}

//Start server
if (module === require.main) {
  startServer();
}

module.exports = server;
