'use strict';

const displayApp = new Vue({
  el: '#display',
  data: { connected: false, game: null, joining: false, roomCode: '', message: '', joinUrl: document.querySelector('#display').dataset.joinUrl || location.origin + '/' },
  computed: {
    podium() {
      const ranks = [...new Set(this.game.standings.map(entry => entry.rank))].slice(0, 3);
      return ranks.map(rank => ({ rank, entries: this.game.standings.filter(entry => entry.rank === rank) }));
    },
  },
  methods: {
    answerStatus(player) {
      if (!player.expected) return 'Not answering this round';
      if (player.received === player.expected) return 'Finished';
      return `${player.received}/${player.expected} · Waiting`;
    },
    joinRoom() {
      this.joining = true;
      this.message = '';
      displaySocket.timeout(10000).emit('display:room:join', { code: this.roomCode.toUpperCase() }, (error, result) => {
        this.joining = false;
        if (error || !result?.ok) this.message = result?.message || 'Could not join room. Retry.';
        else this.roomCode = result.code;
      });
    },
    rejoinRoom() {
      if (!this.roomCode) return;
      displaySocket.timeout(10000).emit('display:room:join', { code: this.roomCode }, (error, result) => {
        if (error || !result?.ok) this.message = result?.message || 'Could not reconnect to room.';
      });
    },
  },
});
const displaySocket = io('/display', { transports: ['websocket'] });
displaySocket.on('disconnect', () => { displayApp.connected = false; });
displaySocket.on('connect', () => displayApp.rejoinRoom());
displaySocket.on('connect_error', () => { displayApp.connected = false; });
displaySocket.on('display:state', state => { displayApp.game = state; displayApp.connected = true; });
