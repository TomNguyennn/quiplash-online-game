'use strict';

function createPairings(players) {
  const count = players.length;
  const prompts = [];
  if (count % 2 === 0) {
    for (let index = 0; index < count; index += 2) prompts.push([players[index], players[index + 1]]);
    return prompts;
  }

  for (let index = 0; index < count; index++) {
    prompts.push([players[index], players[(index + 1) % count]]);
  }
  return prompts;
}

module.exports = { createPairings };
