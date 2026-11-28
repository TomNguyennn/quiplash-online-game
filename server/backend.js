'use strict';

const express = require('express');
const http = require('node:http');
const path = require('node:path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, '../client')));

io.on('connection', (socket) => {
  socket.on('chat message', (message) => {
    if (!message || typeof message !== 'object' ||
        typeof message.name !== 'string' || typeof message.text !== 'string') return;

    const name = message.name.trim();
    const text = message.text.trim();
    if (!name || !text || name.length > 30 || text.length > 500) return;

    io.emit('chat message', { name, text });
  });
});

module.exports = { app, server };

