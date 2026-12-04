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
//Start the server
async function startServer() {
    await require('./server/startup-secrets').loadStartupSecrets();
    const PORT = process.env.PORT || 8080;
    server.listen(PORT, () => {
        console.log(`Server listening on port ${PORT}`);
    });
}

//Start server
if (module === require.main) {
  startServer().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = server;
