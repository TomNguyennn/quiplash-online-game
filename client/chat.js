const socket = io();
const form = document.getElementById('chat-form');
const name = document.getElementById('name');
const message = document.getElementById('message');
const messages = document.getElementById('messages');
const status = document.getElementById('status');

socket.on('connect', () => { status.textContent = 'Connected'; });
socket.on('disconnect', () => { status.textContent = 'Disconnected. Reconnecting…'; });
socket.on('chat message', ({ name, text }) => {
  const item = document.createElement('li');
  const sender = document.createElement('strong');
  sender.textContent = `${name}: `;
  item.append(sender, document.createTextNode(text));
  messages.append(item);
  item.scrollIntoView();
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!socket.connected || !name.value.trim() || !message.value.trim()) return;
  socket.emit('chat message', { name: name.value, text: message.value });
  message.value = '';
  message.focus();
});
