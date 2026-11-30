'use strict';

async function generatePrompts(count) {
  const url = process.env.AI_PROMPT_SERVICE_URL || 'http://127.0.0.1:8182/prompts';
  let response;
  let data;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count }),
      signal: AbortSignal.timeout(30000),
    });
    data = await response.json();
  } catch (error) {
    return { ok: false, statusCode: 502, message: `Prompt service request failed: ${error.message}`, prompts: [] };
  }

  if (!response.ok) {
    return { ok: false, statusCode: response.status, message: data?.error || `Azure OpenAI returned HTTP ${response.status}.`, prompts: [] };
  }
  if (!Array.isArray(data?.prompts)) {
    return { ok: false, statusCode: response.status, message: 'Prompt service response must contain a prompts array.', prompts: [] };
  }

  const invalidPrompts = [];
  const prompts = data.prompts.flatMap((text, index) => {
    if (typeof text !== 'string') {
      invalidPrompts.push(`Prompt ${index + 1} is not text.`);
      return [];
    }
    const prompt = text.trim();
    if (prompt.length < 20 || prompt.length > 100) {
      invalidPrompts.push(`Prompt ${index + 1} has ${prompt.length} characters; expected 20–100.`);
      return [];
    }
    return [{ text: prompt, source: 'ai' }];
  });

  if (!prompts.length) {
    return { ok: false, statusCode: 502, message: `No valid prompts returned. ${invalidPrompts.join(' ')}`, prompts };
  }
  return {
    ok: true,
    statusCode: response.status,
    message: invalidPrompts.length ? `Some generated prompts were rejected. ${invalidPrompts.join(' ')}` : 'Prompts generated.',
    prompts,
    invalidPrompts,
  };
}

module.exports = { generatePrompts };
