const assert = require('node:assert/strict');
const { test } = require('node:test');
const apiRequest = require('../server/shared/api-client');

function configureEnvironment(context, values) {
  for (const name of ['BACKEND', 'AZURE_FUNCTIONS_ENDPOINT', 'AZURE_FUNCTION_API_KEY']) {
    const original = process.env[name];
    context.after(() => {
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    });
    if (values[name] === undefined) delete process.env[name];
    else process.env[name] = values[name];
  }
}

for (const backend of ['http://localhost:8181', 'http://localhost:8181/']) {
  test('uses local backend without leaking an Azure key: ' + backend, async context => {
    configureEnvironment(context, { BACKEND: backend, AZURE_FUNCTION_API_KEY: 'test-key' });
    context.mock.method(global, 'fetch', async (url, options) => {
      assert.equal(url, 'http://localhost:8181/player/login');
      assert.equal(options.headers['x-functions-key'], undefined);
      return { json: async () => ({ result: true }) };
    });
    await apiRequest('/player/login');
  });
}

for (const key of [undefined, 'test-key']) {
  test('prefers Azure endpoint with optional key: ' + Boolean(key), async context => {
    configureEnvironment(context, { BACKEND: 'http://localhost:8181', AZURE_FUNCTIONS_ENDPOINT: 'https://example.azurewebsites.net/api/', AZURE_FUNCTION_API_KEY: key });
    context.mock.method(global, 'fetch', async (url, options) => {
      assert.equal(url, 'https://example.azurewebsites.net/api/player/login');
      assert.equal(options.headers['x-functions-key'], key);
      return { json: async () => ({ result: true }) };
    });
    await apiRequest('/player/login');
  });
}

test('rejects requests when neither endpoint is configured', async context => {
  configureEnvironment(context, {});
  await assert.rejects(apiRequest('player/login'), /BACKEND or AZURE_FUNCTIONS_ENDPOINT is not configured/);
});
