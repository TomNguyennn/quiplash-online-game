var socket = null;

//Prepare game
var app = new Vue({
    el: '#game',
    data: {
        connected: false,
        messages: [],
        chatmessage: '',
        username: '',
        password: '',
        authenticated: false,
        players: [],
        authMessage: '',
        game: { phase: 'lobby', players: [], audience: [], scores: {}, winners: [] },
        privateState: { role: '', prompts: [] },
        promptText: '', promptTags: '', answers: {}, gameMessage: '',
    },
    computed: {
        sortedScoreEntries() {
            return Object.entries(this.game.scores || {}).sort((left, right) => right[1] - left[1])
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
        handleChat(message) {
            if(this.messages.length + 1 > 10) {
                this.messages.pop();
            }
            this.messages.unshift(message);
        },
        chat() {
            socket.emit('chat',this.chatmessage);
            this.chatmessage = '';
        },
        register() {
            socket.emit('auth:register', { username: this.username, password: this.password }, result => {
                this.password = '';
                this.authMessage = result?.message || 'Registration failed.';
            });
        },
        login() {
            socket.emit('auth:login', { username: this.username, password: this.password }, result => {
                this.password = '';
                this.authMessage = result?.message || 'Login failed.';
                if (result?.ok) {
                    this.authenticated = true;
                }
            });
        },
        submitPrompt() {
            socket.emit('prompt:submit', { text: this.promptText, tags: this.promptTags.split(',').map(tag => tag.trim()).filter(Boolean) }, result => { this.gameMessage = result?.message || 'Prompt submission failed.'; if (result?.ok) this.promptText = ''; });
        },
        startGame() { this.requestRound('game:start', 'wait'); },
        requestRound(event, action) { socket.emit(event, { promptShortageAction: action }, result => { this.gameMessage = result.message; }); },
        generateMissingPrompts() { this.requestRound(this.game.phase === 'lobby' ? 'game:start' : 'game:advance', 'generate'); },
        waitForPrompts() { this.requestRound(this.game.phase === 'lobby' ? 'game:start' : 'game:advance', 'wait'); },
        submitAnswer(promptId) { socket.emit('answer:submit', { promptId, text: this.answers[promptId] }, result => { this.gameMessage = result.message; if (result.ok) delete this.answers[promptId]; }); },
        vote(answerer) { socket.emit('vote:submit', { promptId: this.game.prompt.id, answerer }, result => { this.gameMessage = result.message; }); },
        endGame() { socket.emit('game:end', result => { this.gameMessage = result.message; }); },
        advance() { this.requestRound('game:advance', 'wait'); },
    }
});

function connect() {
    //Prepare web socket
    socket = io();

    //Connect
    socket.on('connect', function() {
        //Set connected state to true
        app.connected = true;
    });

    //Handle connection error
    socket.on('connect_error', function(message) {
        alert('Unable to connect: ' + message);
    });

    //Handle disconnection
    socket.on('disconnect', function() {
        app.gameMessage = 'Disconnected. Log back in within 30 seconds to resume.';
        app.connected = false;
        app.authenticated = false;
        app.players = [];
    });

    //Handle incoming chat message
    socket.on('chat', function(message) {
        app.handleChat(message);
    });

    socket.on('lobby:players', function(players) {
        app.players = players;
    });
    socket.on('game:state', function(state) { app.game = state; app.players = state.players; });
    socket.on('game:private', function(state) { app.privateState = state; });


}
