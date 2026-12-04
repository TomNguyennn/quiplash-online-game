'use strict';

const { TOTAL_ROUNDS } = require('./game-state');

function advance(state) {
  if (state.phase === 'answers') {
    state.cancelled = state.prompts.filter(prompt => !prompt.answerers.every(player => prompt.answers[player])).map(prompt => ({ text: prompt.text, reason: 'Missing answer; no points awarded.' }));
    state.prompts = state.prompts.filter(prompt => prompt.answerers.every(player => prompt.answers[player]));
    state.phase = state.prompts.length ? 'voting' : 'scores';
  } else if (state.phase === 'voting') {
    const prompt = state.prompts[state.promptIndex];
    const voteCounts = Object.fromEntries(prompt.answerers.map(username => [username, 0]));
    for (const answerer of Object.values(prompt.votes)) voteCounts[answerer] += 1;
    for (const [username, votes] of Object.entries(voteCounts)) {
      state.scores[username] += state.round * votes * 100;
    }
    state.phase = 'results';
  } else if (state.phase === 'results') {
    state.promptIndex += 1;
    if (state.promptIndex >= state.prompts.length && state.round === TOTAL_ROUNDS) return finishGame(state);
    state.phase = state.promptIndex < state.prompts.length ? 'voting' : 'scores';
  } else if (state.phase === 'scores') {
    if (state.round >= TOTAL_ROUNDS) {
      state.winners = getWinners(state.scores);
      const finalScores = { ...state.scores };
      state.phase = 'game-over';
      return { finished: true, finalScores };
    }
  } else if (state.phase === 'game-over') {
    state.assignedSlots = 0; state.promptShortage = null; state.promptNotice = '';
    state.phase = 'lobby'; state.round = 0; state.prompts = []; state.submittedPrompts = [];
    state.usedPrompts.clear();
    state.cancelled = [];
    state.players = state.players.filter(player => player.connected);
    state.audience = state.audience.filter(player => player.connected);
    state.players.forEach(player => { delete player.resumeAfterRound; });
    state.players.forEach(player => { player.submitted = false; });
    state.scores = Object.fromEntries(state.players.map(player => [player.username, 0]));
    state.winners = [];
    return { finished: false };
  } else throw new Error('Game cannot advance in this phase.');
}


function visibleScores(state) {
  if (state.phase !== 'lobby') return state.scores;
  return Object.fromEntries(state.players.filter(player => player.connected).map(player => [player.username, state.scores[player.username] || 0]));
}


function finishGame(state) {
  state.winners = getWinners(state.scores);
  state.phase = 'game-over';
  return { finished: true, finalScores: { ...state.scores } };
}


function getWinners(scores) {
  const highestScore = Math.max(...Object.values(scores));
  return Object.keys(scores).filter(username => scores[username] === highestScore);
}


module.exports = { advance, visibleScores, finishGame };
