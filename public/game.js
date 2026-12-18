var socket = null;

//Prepare game
var app = new Vue({
    el: '#game',
    data: {
        connected: false, hasQuit: false, sessionVersion: 0,
        pending: false, promptModal: false, earlyWarning: false, celebrationShown: false,
        chatmessage: '',
        username: '',
        password: '',
        authenticated: false,
        roomJoined: false, roomPending: false, roomMessage: '', roomCode: '', roomCodeInput: '',
        players: [],
        authMessage: '',
        game: { phase: 'lobby', players: [], audience: [], scores: {}, winners: [] },
        privateState: { role: '', prompts: [] },
        promptText: '', promptTags: '', answers: {}, gameMessage: '',
    },
    watch: {
        'game.phase'() { this.gameMessage = ''; this.closePrompt(); this.$refs.confirmDialog?.close(); if (this.game.phase === 'lobby') this.celebrationShown = false; this.showCelebration(); },
        authenticated() { this.showCelebration(); },

    },
    computed: {
        advanceLabel() { if (this.game.round === 3 && this.game.isLastPrompt && this.game.phase === 'results') return 'Show final results'; return { answers: 'Finish answers', voting: 'Reveal results', results: 'Next prompt', scores: 'Next round' }[this.game.phase] || 'Continue'; },
        sortedScoreEntries() {
            return Object.entries(this.game.scores || {}).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
                .map(([username, score], index, entries) => ({ username, score, rank: entries.findIndex(([, rankedScore]) => rankedScore === score) + 1 }));
        },
        sortedScores() {
            return Object.fromEntries(this.sortedScoreEntries.map(({ username, score }) => [username, score]));
        },
    },
    mounted: function() {
        connect(); 
    },
    methods: {
        quitGame() {
            if (this.hasQuit) return;
            this.hasQuit = true;
            this.sessionVersion += 1;
            clearTimeout(this.messageTimer);
            this.$refs.confirmDialog?.close();
            this.$refs.podiumDialog?.close();
            this.closePrompt();
            this.authenticated = false;
            this.pending = false;
            this.username = ''; this.password = '';
            this.answers = {}; this.promptText = ''; this.promptTags = '';
            this.authMessage = ''; this.gameMessage = '';
            this.privateState = { role: '', prompts: [] };
            this.players = [];
            this.game = { phase: 'lobby', players: [], audience: [], scores: {}, winners: [] };
            const leavingSocket = socket;
            leavingSocket.timeout(2000).emit('game:quit', async () => {
                try { await fetch('/auth/logout', { method: 'POST', headers: { 'X-Quiplash-Request': '1' } }); }
                finally { leavingSocket.disconnect(); }
            });
        },
        joinAgain() {
            socket.disconnect();
            socket.removeAllListeners();
            this.hasQuit = false;
            this.connected = false;
            this.celebrationShown = false;
            connect();
        },
        showCelebration() {
            if (!this.authenticated || this.game.phase !== 'game-over' || this.celebrationShown) return;
            this.celebrationShown = true;
            this.$nextTick(() => this.$refs.podiumDialog?.showModal());
        },
        closeCelebration() {
            this.$refs.podiumDialog.close();
            this.$nextTick(() => this.$refs.finalHeading?.focus());
        },
        notify(result, successMessage) {
            clearTimeout(this.messageTimer);
            this.gameMessage = result.ok ? successMessage || '' : result.message || 'Something went wrong. Please retry.';
            if (result.ok && this.gameMessage) this.messageTimer = setTimeout(() => { this.gameMessage = ''; }, 3000);
        },
        send(event, payload, callback) {
            if (this.pending) return;
            this.pending = true;
            const phase = this.game.phase;
            const sessionVersion = this.sessionVersion;
            socket.timeout(30000).emit(event, payload, (error, result) => {
                if (this.hasQuit || sessionVersion !== this.sessionVersion) return;
                this.pending = false;
                if (phase !== this.game.phase && !(this.game.phase === 'game-over' && (error || !result?.ok))) return;
                callback(error ? { ok: false, message: 'Request timed out. Please retry.' } : result);
            });
        },
        trapPromptFocus(event) {
            if (!this.promptModal || event.key !== 'Tab') return;
            const controls = event.currentTarget.querySelectorAll('button, input, textarea');
            const first = controls[0], last = controls[controls.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        },
        openPrompt() { this.previousFocus = document.activeElement; this.promptModal = true; this.$nextTick(() => document.querySelector('.prompt-overlay input')?.focus()); },
        closePrompt() { this.promptModal = false; this.previousFocus?.focus(); },
        async requestAuthentication(action) {
            if (this.pending) return;
            this.pending = true;
            try {
                const response = await fetch('/auth/' + action, {
                    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Quiplash-Request': '1' },
                    body: JSON.stringify({ username: this.username, password: this.password }),
                });
                const result = await response.json();
                this.authMessage = result.ok ? '' : result.message || 'Authentication failed.';
                if (result.ok && action === 'login') { socket.disconnect(); socket.connect(); }
                if (result.ok && action === 'register') this.authMessage = 'Account created. You can now log in.';
            } catch { this.authMessage = 'Unable to reach authentication service. Please retry.'; }
            finally { this.password = ''; this.pending = false; }
        },
        register() { return this.requestAuthentication('register'); },
        login() { return this.requestAuthentication('login'); },
        async createRoom() { return this.requestRoom('/rooms', 'POST'); },
        async joinRoom() {
            const code = this.roomCodeInput.toUpperCase();
            return this.requestRoom('/rooms/' + encodeURIComponent(code) + '/join', 'POST');
        },
        async requestRoom(url, method) {
            if (this.roomPending) return;
            this.roomPending = true;
            this.roomMessage = 'Connecting to room…';
            try {
                const response = await fetch(url, { method, headers: { 'X-Quiplash-Request': '1' } });
                const result = await response.json();
                if (!response.ok || !result.ok) { this.roomMessage = result.message || 'Could not open the room.'; return; }
                this.roomCode = result.code;
                this.roomMessage = `Room ${result.code} ready. Joining the game…`;
                socket.disconnect();
                socket.connect();
                this.roomJoined = true;
            } catch { this.roomMessage = 'Could not reach the room service. Please retry.'; }
            finally { this.roomPending = false; }
        },
        submitPrompt() {
            this.send('prompt:submit', { text: this.promptText, tags: this.promptTags.split(',').map(tag => tag.trim()).filter(Boolean) }, result => { this.notify(result, 'Prompt submitted.'); if (result?.ok) { this.promptText = ''; this.promptTags = ''; this.closePrompt(); } });
        },
        startGame() { this.requestRound('game:start', 'wait'); },
        requestRound(event, action) { this.send(event, { promptShortageAction: action }, result => this.notify(result)); },
        generateMissingPrompts() { this.requestRound(this.game.phase === 'lobby' ? 'game:start' : 'game:advance', 'generate'); },
        waitForPrompts() { this.requestRound(this.game.phase === 'lobby' ? 'game:start' : 'game:advance', 'wait'); },
        submitAnswer(promptId) { this.send('answer:submit', { promptId, text: this.answers[promptId] }, result => { this.notify(result); if (result.ok) this.$delete(this.answers, promptId); }); },
        vote(answerer) { this.send('vote:submit', { promptId: this.game.prompt.id, answerer }, result => { this.notify(result); }); },
        endGame() { const version = this.sessionVersion; socket.emit('game:end', result => { if (!this.hasQuit && version === this.sessionVersion) this.notify(result); }); },
        advance() { if (this.game.phase === 'voting' && this.game.votingProgress.cast < this.game.votingProgress.eligible) { this.$refs.confirmDialog.showModal(); return; } this.requestRound('game:advance', 'wait'); },
        confirmReveal() { this.$refs.confirmDialog.close(); this.requestRound('game:advance', 'wait'); },
    }
});

function connect() {
    //Prepare web socket
    socket = io();

    //Connect
    socket.on('connect', async function() {
        app.connected = true;
        try {
            const response = await fetch('/auth/session');
            if (!response.ok || app.hasQuit) return;
            socket.emit('auth:login', {}, result => {
                app.authenticated = Boolean(result.ok);
                if (!result.ok) app.authMessage = result.message;
            });
        } catch { app.authMessage = 'Session recovery failed. Please retry.'; }
    });

    //Handle connection error
    socket.on('connect_error', function(message) {
        app.gameMessage = 'Unable to connect. Retrying?';
    });

    //Handle disconnection
    socket.on('disconnect', function() {
        if (app.hasQuit) { app.connected = false; return; }
        app.gameMessage = 'Disconnected. Reconnecting automatically; your place is reserved for five minutes.';
        app.connected = false;
        app.authenticated = false;
        app.players = [];
    });

    socket.on('lobby:players', function(players) {
        app.players = players;
    });
    socket.on('game:state', function(state) { if (app.hasQuit) return; app.game = state; app.players = state.players; });
    socket.on('game:private', function(state) { if (app.hasQuit) return; app.privateState = state; if (state.username) app.username = state.username; });


}

setInterval(async () => {
    if (!app.authenticated || app.hasQuit) return;
    try {
        const response = await fetch('/auth/refresh', { method: 'POST', headers: { 'X-Quiplash-Request': '1' } });
        if (response.ok) { socket.disconnect(); socket.connect(); }
        else { app.authenticated = false; app.authMessage = 'Session expired. Log in again.'; }
    } catch { app.gameMessage = 'Session refresh failed. Retrying shortly.'; }
}, 10 * 60 * 1000);
