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
      displaySocket.emit('display:room:join', { code: this.roomCode.toUpperCase() }, result => {
        this.joining = false;
        if (!result?.ok) this.message = result?.message || 'Could not join room.';
        else this.roomCode = result.code;
      });
    },
  },
});
const displaySocket = io('/display', { transports: ['websocket'] });
displaySocket.on('disconnect', () => { displayApp.connected = false; });
displaySocket.on('connect_error', () => { displayApp.connected = false; });
displaySocket.on('display:state', state => { displayApp.game = state; displayApp.connected = true; });
