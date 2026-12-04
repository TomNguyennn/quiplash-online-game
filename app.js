'use strict';

require('dotenv').config();

//Set up express
const express = require('express');
const app = express();

//Setup socket.io
const server = require('http').Server(app);
const io = require('socket.io')(server);
require('./server/main')(io);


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
