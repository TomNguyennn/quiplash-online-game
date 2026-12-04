'use strict';

const { AzureOpenAI } = require('openai');

const AZURE_OPENAI_API_VERSION = '2024-12-01-preview';
const AZURE_OPENAI_MODEL = 'gpt-5.4-nano';

async function generatePrompts(count) {
  let data;
  try {
    for (const name of ['AI_URL', 'AI_KEY']) {
      if (!process.env[name]) throw new Error(`${name} is not configured`);
    }
    const client = new AzureOpenAI({
      endpoint: process.env.AI_URL,
      apiKey: process.env.AI_KEY,
      apiVersion: AZURE_OPENAI_API_VERSION,
      timeout: 30000,
      maxRetries: 0,
    });
    const response = await client.chat.completions.create({
      model: AZURE_OPENAI_MODEL,
      messages: [
        { role: 'system', content: 'You write clean, witty questions for a game where players compete to give the funniest answer. Return a JSON object with a prompts array.' },
        { role: 'user', content: `Create ${count} fun questions using only general knowledge. Each question must be 20-100 characters.` },
      ],
      response_format: { type: 'json_object' },
      max_completion_tokens: 16384,
    });
    data = JSON.parse(response.choices[0]?.message?.content || '');
  } catch (error) {
    return { ok: false, statusCode: error.status || 502, message: `Azure OpenAI request failed: ${error.message}`, prompts: [] };
  }
  if (!Array.isArray(data?.prompts)) {
    return { ok: false, statusCode: 502, message: 'Azure OpenAI response must contain a prompts array.', prompts: [] };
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
    statusCode: 200,
    message: invalidPrompts.length ? `Some generated prompts were rejected. ${invalidPrompts.join(' ')}` : 'Prompts generated.',
    prompts,
    invalidPrompts,
  };
}

module.exports = { generatePrompts };
