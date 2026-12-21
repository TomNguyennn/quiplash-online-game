'use strict';

const { createPairings } = require('./pairings');

const MAX_PLAYERS = 8;
const TOTAL_ROUNDS = 3;

function createGameState() {
  return {
    gameId: crypto.randomUUID(),
    assignedSlots: 0, promptShortage: null, promptNotice: '',
    phase: 'lobby', round: 0, players: [], audience: [], admin: null,
    submittedPrompts: [], usedPrompts: new Set(), prompts: [], promptIndex: 0, scores: {},
  };
}


function addMember(state, member) {
  const existing = [...state.players, ...state.audience].find(item => item.username.toLowerCase() === member.username.toLowerCase());
  
  if (existing) return { status: 'ALREADY_EXISTS', member: existing };
  
  member.role = state.phase === 'lobby' && state.players.length < MAX_PLAYERS ? 'player' : 'audience';
  
  (member.role === 'player' ? state.players : state.audience).push(member);

  if (member.role === 'player' && !state.admin) {
    state.admin = member.username;
  }
  
  if (member.role === 'player') state.scores[member.username] = state.scores[member.username] || 0;
  return { status: member.role === 'player' ? 'PLAYER_ADDED' : 'AUDIENCE_ADDED', member };
}

function removeMember(state, username) {
  delete state.scores[username];
  state.players = state.players.filter(player => player.username !== username);
  state.audience = state.audience.filter(player => player.username !== username);
  if (state.admin === username) state.admin = state.players[0]?.username || null;
}

function startRound(state, prompts) {
  state.cancelled = [];
  state.round += 1;
  state.phase = 'answers';
  state.promptIndex = 0;
  prompts.forEach(prompt => state.usedPrompts.add(prompt.text.trim().toLocaleLowerCase()));
  state.prompts = createPairings(state.players.filter(player => player.connected !== false)).map((pair, index) => ({
    id: crypto.randomUUID(),
    text: prompts[index].text,
    source: prompts[index].source,
    answerers: pair.map(player => player.username),
    answers: {}, votes: {},
  }));
}

module.exports = { createGameState, addMember, removeMember, startRound, MAX_PLAYERS, TOTAL_ROUNDS };
