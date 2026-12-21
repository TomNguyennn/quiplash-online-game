var socket = null;

function getIdempotencyKey(event, scope) {
    const storageKey = `quiplash:operation:${event}:${scope}`;
    let key = sessionStorage.getItem(storageKey);
    if (!key) {
        key = crypto.randomUUID().replaceAll('-', '');
        sessionStorage.setItem(storageKey, key);
    }
    return { key, storageKey };
}

function joinSocketRoom(code, callback) {
    const operation = getIdempotencyKey('socket:room:join', `${code}:${socket.id}`);
    socket.timeout(30000).emit('game:room:join', {
        code, idempotencyKey: operation.key,
    }, (error, result) => {
        if (error) {
            callback({ ok: false, statusCode: 503, message: 'Room join timed out. Reconnect and retry.' });
            return;
        }
        sessionStorage.removeItem(operation.storageKey);
        callback(result);
    });
}

//Prepare game
var app = new Vue({
    el: '#game',
    data: {
        connected: false, hasQuit: false, sessionVersion: 0,
        pendingOperations: {}, authPending: false, promptModal: false, earlyWarning: false, celebrationShown: false,
        recoveryPending: false, recoveryMessage: '',
        chatmessage: '',
        username: '',
        password: '',
        authenticated: false,
        roomJoined: false, roomPending: false, roomMessage: '', roomCode: sessionStorage.getItem('quiplashRoomCode') || '', roomCodeInput: '',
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
            const roomCode = this.roomCode;
            this.hasQuit = true;
            this.sessionVersion += 1;
            clearTimeout(this.messageTimer);
            this.$refs.confirmDialog?.close();
            this.$refs.podiumDialog?.close();
            this.closePrompt();
            this.authenticated = false;
            this.roomJoined = false;
            this.roomCode = '';
            this.recoveryPending = false;
            this.recoveryMessage = '';
            sessionStorage.removeItem('quiplashRoomCode');
            this.pendingOperations = {};
            clearTimeout(this.roundOperationTimer);
            sessionStorage.removeItem('quiplash:pending-round-operation');
            this.username = ''; this.password = '';
            this.answers = {}; this.promptText = ''; this.promptTags = '';
            this.authMessage = ''; this.gameMessage = '';
            this.privateState = { role: '', prompts: [] };
            this.players = [];
            this.game = { phase: 'lobby', players: [], audience: [], scores: {}, winners: [] };
            const leavingSocket = socket;
            const operation = getIdempotencyKey('game:quit', roomCode || 'current-room');
            const logoutOperation = getIdempotencyKey('auth:logout', roomCode || 'current-session');
            leavingSocket.timeout(2000).emit('game:quit', { idempotencyKey: operation.key }, async (error, result) => {
                if (!error && (result?.ok || (result?.statusCode >= 400 && result.statusCode < 500))) {
                    sessionStorage.removeItem(operation.storageKey);
                }
                try {
                    const response = await fetch('/auth/logout', { method: 'POST', signal: AbortSignal.timeout(10000), headers: {
                        'X-Quiplash-Request': '1', 'Idempotency-Key': logoutOperation.key,
                    } });
                    if (response.ok || (response.status >= 400 && response.status < 500)) {
                        sessionStorage.removeItem(logoutOperation.storageKey);
                    }
                } catch {}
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
        operationKey(event, payload = {}) { return `${event}:${payload.promptId || ''}`; },
        isPending(event, payload = {}) { return Boolean(this.pendingOperations[this.operationKey(event, payload)]); },
        send(event, payload, callback) {
            const operationKey = this.operationKey(event, payload);
            if (this.pendingOperations[operationKey]) return;
            this.$set(this.pendingOperations, operationKey, true);
            const sessionVersion = this.sessionVersion;
            const scope = payload.promptId || `${this.roomCode}:${this.game.round}`;
            const operation = getIdempotencyKey(event, scope);
            socket.timeout(30000).emit(event, { ...payload, idempotencyKey: operation.key }, (error, result) => {
                if (this.hasQuit || sessionVersion !== this.sessionVersion) return;
                this.$delete(this.pendingOperations, operationKey);
                const response = error ? { ok: false, message: 'Request timed out. Please retry.' } : result;
                const changedInputConflict = response?.message?.includes('different input');
                const definitiveClientError = response?.statusCode >= 400 && response.statusCode < 500 && response.statusCode !== 409;
                if (!error && (response?.ok || definitiveClientError || changedInputConflict)) {
                    sessionStorage.removeItem(operation.storageKey);
                }
                callback(response);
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
            if (this.authPending) return;
            this.authPending = true;
            const operation = getIdempotencyKey(`auth:${action}`, this.username.toLowerCase());
            try {
                const response = await fetch('/auth/' + action, {
                    method: 'POST', signal: AbortSignal.timeout(10000), headers: {
                        'Content-Type': 'application/json', 'X-Quiplash-Request': '1',
                        'Idempotency-Key': operation.key,
                    },
                    body: JSON.stringify({ username: this.username, password: this.password }),
                });
                const result = await response.json();
                if (result.ok || result.message?.includes('different input') ||
                    (response.status >= 400 && response.status < 500)) {
                    sessionStorage.removeItem(operation.storageKey);
                }
                this.authMessage = result.ok ? '' : result.message || 'Authentication failed.';
                if (result.ok && action === 'login') { socket.disconnect(); socket.connect(); }
                if (result.ok && action === 'register') this.authMessage = 'Account created. You can now log in.';
            } catch { this.authMessage = 'Unable to reach authentication service. Please retry.'; }
            finally { this.password = ''; this.authPending = false; }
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
            const operation = getIdempotencyKey('http:room', `${method}:${url}`);
            try {
                const response = await fetch(url, { method, signal: AbortSignal.timeout(10000), headers: {
                    'X-Quiplash-Request': '1', 'Idempotency-Key': operation.key,
                } });
                const result = await response.json();
                if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 409)) {
                    sessionStorage.removeItem(operation.storageKey);
                }
                if (!response.ok || !result.ok) { this.roomMessage = result.message || 'Could not open the room.'; return; }
                this.roomCode = result.code;
                sessionStorage.setItem('quiplashRoomCode', result.code);
                this.roomMessage = `Room ${result.code} ready. Joining the game…`;
                joinSocketRoom(result.code, joined => {
                    if (!joined?.ok) {
                        this.roomMessage = joined?.message || 'Room was created, but the game could not be joined. Retry using its code.';
                        return;
                    }
                    this.roomJoined = true;
                    this.authenticated = true;
                    this.roomMessage = '';
                    this.gameMessage = '';
                    this.resumeRoundOperation();
                });
            } catch { this.roomMessage = 'Could not reach the room service. Please retry.'; }
            finally { this.roomPending = false; }
        },
        submitPrompt() {
            this.send('prompt:submit', { text: this.promptText, tags: this.promptTags.split(',').map(tag => tag.trim()).filter(Boolean) }, result => { this.notify(result, 'Prompt submitted.'); if (result?.ok) { this.promptText = ''; this.promptTags = ''; this.closePrompt(); } });
        },
        startGame() { this.requestRound('game:start', 'wait'); },
        requestRound(event, action) {
            this.send(event, { promptShortageAction: action }, result => {
                if (result?.status === 'pending' && result.operationId) {
                    sessionStorage.setItem('quiplash:pending-round-operation', result.operationId);
                    this.gameMessage = 'Preparing the next round…';
                    this.pollRoundOperation(result.operationId);
                    return;
                }
                this.notify(result);
            });
        },
        resumeRoundOperation() {
            const operationId = sessionStorage.getItem('quiplash:pending-round-operation');
            if (operationId) this.pollRoundOperation(operationId);
        },
        pollRoundOperation(operationId) {
            clearTimeout(this.roundOperationTimer);
            const sessionVersion = this.sessionVersion;
            const poll = () => {
                if (this.hasQuit || sessionVersion !== this.sessionVersion || !socket?.connected) {
                    if (!this.hasQuit && sessionVersion === this.sessionVersion) {
                        this.roundOperationTimer = setTimeout(poll, 1500);
                    }
                    return;
                }
                socket.timeout(5000).emit('game:operation:status', { operationId }, (error, result) => {
                    if (this.hasQuit || sessionVersion !== this.sessionVersion) return;
                    if (error || result?.status === 'pending') {
                        this.gameMessage = 'Preparing the next round…';
                        this.roundOperationTimer = setTimeout(poll, 1500);
                        return;
                    }
                    sessionStorage.removeItem('quiplash:pending-round-operation');
                    this.notify(result);
                });
            };
            poll();
        },
        generateMissingPrompts() { this.requestRound(this.game.phase === 'lobby' ? 'game:start' : 'game:advance', 'generate'); },
        waitForPrompts() { this.requestRound(this.game.phase === 'lobby' ? 'game:start' : 'game:advance', 'wait'); },
        submitAnswer(promptId) { this.send('answer:submit', { promptId, text: this.answers[promptId] }, result => { this.notify(result); if (result.ok) this.$delete(this.answers, promptId); }); },
        vote(answerer) { this.send('vote:submit', { promptId: this.game.prompt.id, answerer }, result => { this.notify(result); }); },
        endGame() {
            this.send('game:end', {}, result => this.notify(result));
        },
        advance() { if (this.game.phase === 'voting' && this.game.votingProgress.cast < this.game.votingProgress.eligible) { this.$refs.confirmDialog.showModal(); return; } this.requestRound('game:advance', 'wait'); },
        confirmReveal() { this.$refs.confirmDialog.close(); this.requestRound('game:advance', 'wait'); },
    }
});

function connect() {
    //Prepare web socket
    socket = io({ transports: ['websocket'] });

    //Connect
    socket.on('connect', async function() {
        app.connected = true;
        app.recoveryPending = true;
        app.recoveryMessage = '';
        try {
            const response = await fetch('/auth/session', { signal: AbortSignal.timeout(10000) });
            if (!response.ok) {
                app.recoveryPending = false;
                app.recoveryMessage = response.status === 401
                    ? (app.roomCode ? 'Your session expired. Log in to rejoin.' : '')
                    : 'Session recovery failed. Please retry.';
                return;
            }
            if (app.hasQuit) return;
            if (app.roomCode) {
                joinSocketRoom(app.roomCode, result => {
                    app.recoveryPending = false;
                    if (!result?.ok) {
                        app.roomJoined = false;
                        app.authenticated = true;
                        app.roomCodeInput = app.roomCode;
                        app.recoveryMessage = result?.message || 'Could not rejoin the room. Enter its code to retry.';
                        return;
                    }
                    app.roomJoined = true;
                    app.authenticated = true;
                    app.recoveryMessage = '';
                    app.gameMessage = '';
                    app.roomMessage = '';
                    app.resumeRoundOperation();
                });
                return;
            }
            socket.emit('auth:login', {}, result => {
                app.recoveryPending = false;
                app.authenticated = Boolean(result.ok);
                if (!result.ok) app.authMessage = result.message;
                app.recoveryMessage = result.ok ? '' : result.message || 'Session recovery failed.';
                if (result.ok) app.gameMessage = '';
            });
        } catch {
            app.recoveryPending = false;
            app.recoveryMessage = 'Session recovery failed. Please retry.';
        }
    });

    //Handle connection error
    socket.on('connect_error', function(message) {
        app.gameMessage = 'Unable to connect. Retrying?';
    });

    //Handle disconnection
    socket.on('disconnect', function() {
        if (app.hasQuit) { app.connected = false; return; }
        app.gameMessage = 'Disconnected. Reconnecting automatically; your place is reserved for five minutes.';
        app.recoveryPending = true;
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
    const operation = getIdempotencyKey('auth:refresh', app.username.toLowerCase());
    try {
        const response = await fetch('/auth/refresh', { method: 'POST', signal: AbortSignal.timeout(10000), headers: {
            'X-Quiplash-Request': '1', 'Idempotency-Key': operation.key,
        } });
        if (response.ok) {
            sessionStorage.removeItem(operation.storageKey);
            app.recoveryPending = true;
            app.recoveryMessage = 'Refreshing your session and restoring the room…';
            socket.disconnect(); socket.connect();
        }
        else {
            app.authenticated = false;
            app.recoveryPending = false;
            app.recoveryMessage = 'Session expired. Log in again.';
            app.authMessage = app.recoveryMessage;
        }
    } catch {
        app.recoveryPending = false;
        app.recoveryMessage = 'Session refresh failed. Retrying shortly.';
    }
}, 10 * 60 * 1000);
