'use strict';

const { visibleScores } = require('./game-lifecycle');

function buildDisplayState(state) {
  const submissions = {};
  for (const prompt of state.submittedPrompts) {
    if (prompt.username) submissions[prompt.username] = (submissions[prompt.username] || 0) + 1;
  }
  const standings = Object.entries(visibleScores(state))
    .sort(([leftName, leftScore], [rightName, rightScore]) => rightScore - leftScore || leftName.localeCompare(rightName))
    .map(([username, score], index, entries) => ({
      username, score, rank: entries.findIndex(([, value]) => value === score) + 1,
    }));
  return {
    phase: state.phase, round: state.round, admin: state.admin,
    players: state.players.map(player => {
      const assignments = state.prompts.filter(prompt => prompt.answerers.includes(player.username));
      return { username: player.username, connected: player.connected !== false, inactive: Boolean(player.inactive),
        expected: assignments.length, received: assignments.filter(prompt => prompt.answers[player.username]).length };
    }),
    audienceCount: state.audience.length,
    submissions, submissionCount: state.submittedPrompts.length,
    standings, winners: state.winners || [],
    prompt: buildDisplayPrompt(state),
  };
}

function buildDisplayPrompt(state) {
  const prompt = state.prompts[state.promptIndex];
  if (!prompt || !['voting', 'results'].includes(state.phase)) return null;
  const eligible = [...state.players, ...state.audience]
    .filter(member => !prompt.answerers.includes(member.username) && (member.connected || prompt.votes[member.username]));
  return {
    text: prompt.text,
    cast: eligible.filter(member => prompt.votes[member.username]).length,
    eligible: eligible.length,
    answers: prompt.answerers.map((username, index) => {
      const answer = { label: String.fromCharCode(65 + index), text: prompt.answers[username] || '' };
      if (state.phase === 'results') {
        const votes = Object.values(prompt.votes).filter(value => value === username).length;
        Object.assign(answer, { username, votes, points: state.round * votes * 100 });
      }
      return answer;
    }),
  };
}

module.exports = { buildDisplayState };
