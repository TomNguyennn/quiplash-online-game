'use strict';

require('dotenv').config();

const { generatePrompts } = require('../server/src/modules/ai-prompt-service');
const submitPrompt = require('../server/src/modules/submit-prompt');

async function seedPrompts() {
  const username = process.env.PROMPT_SEED_USERNAME;
  if (!username) throw new Error('Set PROMPT_SEED_USERNAME to an existing API player.');

  const generated = await generatePrompts(20);
  if (!generated.ok) throw new Error(generated.message);
  if (generated.prompts.length !== 20) {
    throw new Error(`Azure AI returned ${generated.prompts.length} valid prompts; expected 20.`);
  }

  let seeded = 0;
  for (const prompt of generated.prompts) {
    const result = await submitPrompt({ username, text: prompt.text, tags: ['funny', 'general'] });
    if (!result.ok) {
      console.error(`Stopped after ${seeded} prompts: ${result.message}`);
      process.exitCode = 1;
      return;
    }
    seeded += 1;
  }

  console.log(`Seeded ${seeded} AI generated prompts for ${username}.`);
}

seedPrompts().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
