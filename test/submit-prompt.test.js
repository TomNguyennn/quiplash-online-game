'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const submitPrompt = require('../server/src/modules/submit-prompt');

test('returns the backend operation ID and status for a completed prompt', async context => {
  const originalEnvironment = {
    BACKEND: process.env.BACKEND,
    AZURE_FUNCTIONS_ENDPOINT: process.env.AZURE_FUNCTIONS_ENDPOINT,
    AZURE_FUNCTIONS_ENDPOINT: process.env.AZURE_FUNCTIONS_ENDPOINT,
    AZURE_FUNCTION_API_KEY: process.env.AZURE_FUNCTION_API_KEY,
    SERVICE_IDENTITY_SECRET: process.env.SERVICE_IDENTITY_SECRET,
  };
  process.env.BACKEND = 'https://functions.example.test/api';
  process.env.AZURE_FUNCTIONS_ENDPOINT = 'https://functions.example.test/api';
  process.env.AZURE_FUNCTIONS_ENDPOINT = 'https://functions.example.test/api';
  process.env.AZURE_FUNCTION_API_KEY = 'function-key';
  process.env.SERVICE_IDENTITY_SECRET = 'a'.repeat(40);
  context.after(() => {
    for (const [name, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  context.mock.method(global, 'fetch', async () => new Response(JSON.stringify({
    result: true,
    msg: 'OK',
    operationId: 'prompt-operation-123',
    status: 'completed',
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

  const result = await submitPrompt({
    username: 'Alice',
    text: 'What is a good test question?',
    tags: ['testing'],
    idempotencyKey: 'prompt-idempotency-1234',
  });

  assert.equal(result.ok, true);
  assert.equal(result.operationId, 'prompt-operation-123');
  assert.equal(result.status, 'completed');
});

test('polls the same durable translation operation until it completes', async context => {
  const originalEnvironment = {
    BACKEND: process.env.BACKEND,
    AZURE_FUNCTIONS_ENDPOINT: process.env.AZURE_FUNCTIONS_ENDPOINT,
    AZURE_FUNCTION_API_KEY: process.env.AZURE_FUNCTION_API_KEY,
    SERVICE_IDENTITY_SECRET: process.env.SERVICE_IDENTITY_SECRET,
  };
  process.env.BACKEND = 'https://functions.example.test/api';
  process.env.AZURE_FUNCTIONS_ENDPOINT = 'https://functions.example.test/api';
  process.env.AZURE_FUNCTION_API_KEY = 'function-key';
  process.env.SERVICE_IDENTITY_SECRET = 'a'.repeat(40);
  context.after(() => {
    for (const [name, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const requests = [];
  context.mock.method(global, 'fetch', async url => {
    requests.push(String(url));
    const pending = requests.length === 1;
    return new Response(JSON.stringify({
      result: true,
      msg: pending ? 'Prompt translation is in progress.' : 'OK',
      operationId: 'prompt-operation-123',
      status: pending ? 'pending' : 'completed',
    }), {
      status: pending ? 202 : 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  const result = await submitPrompt({
    username: 'Alice',
    text: 'What is a good test question?',
    tags: ['testing'],
    idempotencyKey: 'prompt-idempotency-1234',
  });

  assert.equal(result.ok, true);
  assert.equal(result.operationId, 'prompt-operation-123');
  assert.equal(result.status, 'completed');
  assert.deepEqual(requests, [
    'https://functions.example.test/api/prompt/create',
    'https://functions.example.test/api/prompt/status',
  ]);
});
