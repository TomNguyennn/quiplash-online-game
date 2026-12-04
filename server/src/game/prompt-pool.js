'use strict';

function shuffle(items, random) {
  const result = items.slice();
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function buildPromptPool({ past, submitted, generated, slots, previousSlots = 0, used = new Set(), random = Math.random }) {
  const key = prompt => prompt.text.trim().toLowerCase();
  const currentTexts = new Set(submitted.map(key));
  const seen = new Set(used);
  function unique(prompts) {
    return prompts.filter(prompt => {
      const text = key(prompt);
      if (seen.has(text)) return false;
      seen.add(text);
      return true;
    });
  }
  const fresh = shuffle(unique(submitted), random);
  const old = shuffle(unique(past.filter(prompt => !currentTexts.has(key(prompt)))), random);
  const ai = shuffle(unique(generated), random);
  const newQuota = Math.ceil((previousSlots + slots) / 2) - Math.ceil(previousSlots / 2);
  const pastQuota = slots - newQuota;
  const selectedPast = old.slice(0, pastQuota);
  const requiredNew = slots - selectedPast.length;
  const selectedNew = [];
  if (previousSlots === 0 && ai.length) selectedNew.push(ai.shift());
  selectedNew.push(...fresh.slice(0, requiredNew - selectedNew.length));
  selectedNew.push(...ai.slice(0, requiredNew - selectedNew.length));
  return {
    prompts: shuffle([...selectedPast, ...selectedNew], random),
    missing: requiredNew - selectedNew.length,
    missingAi: previousSlots === 0 && !selectedNew.some(prompt => prompt.source === 'ai'),
    pastShortfall: pastQuota - selectedPast.length,
  };
}

module.exports = { buildPromptPool };
