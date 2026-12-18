'use strict';

require('dotenv').config();

//Set up express
const express = require('express');
const app = express();
const { configureSessions } = require('./server/src/modules/session-config');
const { createSessionRoutes, readSessionToken } = require('./server/src/modules/session-routes');
const { createRoomRoutes } = require('./server/src/modules/room-routes');
const { createRoomService } = require('./server/src/modules/room-service');
const configuration = configureSessions();
app.use('/auth', createSessionRoutes({ ...configuration, auth: require('./server/src/modules/auth-service') }));
app.use('/rooms', createRoomRoutes({ ...configuration, rooms: createRoomService(configuration.rooms) }));

//Setup socket.io
const server = require('http').Server(app);
const io = require('socket.io')(server, {
  transports: ['websocket'],
  allowRequest: (request, callback) => callback(null, request.headers.origin === configuration.origin),
});
if (process.env.REDIS_URL) {
  const { createClient } = require('redis');
  const { createAdapter } = require('@socket.io/redis-adapter');
  const pubClient = createClient({ url: process.env.REDIS_URL });
  const subClient = pubClient.duplicate();
  Promise.all([pubClient.connect(), subClient.connect()]).then(() => {
    io.adapter(createAdapter(pubClient, subClient));
  }).catch(() => {
    console.error('Redis adapter connection failed; shared socket broadcasts are unavailable.');
    process.exitCode = 1;
  });
  server.on('close', () => Promise.allSettled([pubClient.quit(), subClient.quit()]));
}
io.use((socket, next) => {
  socket.use(async (packet, proceed) => {
    try {
      const session = await configuration.sessions.authenticate(readSessionToken(socket.request));
      socket.data.session = session;
      proceed();
    } catch {
      const acknowledge = packet[packet.length - 1];
      if (typeof acknowledge === 'function') acknowledge({ ok: false, statusCode: 401, message: 'Log in again.' });
    }
  });
  next();
});
require('./server/main')(io, { sessions: configuration.sessions });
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
function startServer() {
    const port = process.env.PORT || 8080;
    server.on('error', error => {
        console.error(error.message);
        process.exitCode = 1;
    });
    server.listen(port, () => {
        console.log(`Server listening on port ${port}`);
    });
}

//Start server
if (module === require.main) {
  startServer();
}

module.exports = server;
