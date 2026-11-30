'use strict';

function buildPromptPool({ past, submitted, generated, promptsPerRound, rounds }) {
  const slots = promptsPerRound * rounds;
  const aiPrompt = generated[0];
  if (!aiPrompt) throw new Error('Azure OpenAI returned no prompts.');

  const pastPrompts = past.slice();
  const newPrompts = submitted.slice();
  const aiPrompts = generated.slice(1);
  const pool = [];
  for (let index = 0; index < slots; index++) {
    if (index === 0) {
      pool.push(aiPrompt);
      continue;
    }
    const preferPast = index % 2 === 1;
    const source = preferPast ? pastPrompts : newPrompts;
    const fallback = preferPast ? newPrompts : pastPrompts;
    pool.push(source.shift() || fallback.shift() || aiPrompts.shift());
  }
  return pool.filter(Boolean);
}

module.exports = { buildPromptPool };
