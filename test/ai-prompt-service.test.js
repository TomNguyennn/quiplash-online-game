const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { generatePrompts } = require('../server/src/modules/ai-prompt-service');

test('generates and filters prompts through Azure OpenAI', async () => {
  let request;
  const server = createServer(async (incoming, outgoing) => {
    request = {
      url: incoming.url,
      key: incoming.headers['api-key'],
      body: JSON.parse(await new Promise(resolve => {
        let body = '';
        incoming.on('data', chunk => { body += chunk; });
        incoming.on('end', () => resolve(body));
      })),
    };
    outgoing.setHeader('Content-Type', 'application/json');
    outgoing.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        prompts: ['  What would a talking fridge complain about?  ', 'short', 12],
      }) } }],
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const originalEnvironment = {
    AI_URL: process.env.AI_URL,
    AI_KEY: process.env.AI_KEY,
    AZURE_OPENAI_MODEL: process.env.AZURE_OPENAI_MODEL,
    AZURE_OPENAI_API_VERSION: process.env.AZURE_OPENAI_API_VERSION,
  };
  Object.assign(process.env, {
    AI_URL: `http://127.0.0.1:${server.address().port}`,
    AI_KEY: 'test-key',
    AZURE_OPENAI_MODEL: 'ignored-deployment',
    AZURE_OPENAI_API_VERSION: 'ignored-version',
  });

  try {
    const result = await generatePrompts(3);
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(result.prompts, [{ text: 'What would a talking fridge complain about?', source: 'ai' }]);
    assert.equal(request.key, 'test-key');
    assert.match(request.url, /gpt-5\.4-nano\/chat\/completions\?api-version=2024-12-01-preview/);
    assert.equal(request.body.model, 'gpt-5.4-nano');
    assert.match(request.body.messages[1].content, /3 fun questions/);
  } finally {
    for (const [name, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await new Promise(resolve => server.close(resolve));
  }
});

for (const missing of ['AI_KEY', 'AI_URL']) {
  test('reports missing ' + missing, async context => {
    for (const name of ['AI_KEY', 'AI_URL']) {
      const original = process.env[name];
      context.after(() => {
        if (original === undefined) delete process.env[name];
        else process.env[name] = original;
      });
      process.env[name] = name === 'AI_URL' ? 'https://example.openai.azure.com' : 'test-key';
    }
    delete process.env[missing];
    const result = await generatePrompts(1);
    assert.equal(result.ok, false);
    assert.equal(result.message, 'Azure OpenAI request failed: ' + missing + ' is not configured');
  });
}
