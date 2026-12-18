const assert = require('node:assert/strict');
const { test } = require('node:test');
const apiRequest = require('../server/shared/api-client');

test('sends the Azure Function key only in the header and rejects redirects', async context => {
  configureEnvironment(context, { BACKEND: 'https://example.azurewebsites.net/', AZURE_FUNCTION_API_KEY: 'test-key' });
  context.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://example.azurewebsites.net/player/login');
    assert.equal(options.headers['x-functions-key'], 'test-key');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['Content-Type'], 'application/json');
    return { json: async () => ({ result: true }) };
  });
  await apiRequest('player/login', 'POST', { username: 'Alice' });
});

test('refuses a remote backend without a Function key', async context => {
  configureEnvironment(context, { BACKEND: 'https://example.azurewebsites.net' });
  await assert.rejects(apiRequest('player/login'), /AZURE_FUNCTION_API_KEY is not configured/);
});

test('refuses to send a Function key over remote HTTP', async context => {
  configureEnvironment(context, { BACKEND: 'http://example.azurewebsites.net', AZURE_FUNCTION_API_KEY: 'test-key' });
  await assert.rejects(apiRequest('player/login'), /must use HTTPS/);
});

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
    configureEnvironment(context, { BACKEND: backend, AZURE_FUNCTIONS_ENDPOINT: 'https://ignored.example', AZURE_FUNCTION_API_KEY: 'test-key' });
    context.mock.method(global, 'fetch', async (url, options) => {
      assert.equal(url, 'http://localhost:8181/player/login');
      assert.equal(options.headers['x-functions-key'], undefined);
      return { json: async () => ({ result: true }) };
    });
    await apiRequest('/player/login');
  });
}

test('rejects requests when BACKEND is missing despite a legacy endpoint', async context => {
  configureEnvironment(context, { AZURE_FUNCTIONS_ENDPOINT: 'https://ignored.example' });
  await assert.rejects(apiRequest('player/login'), /BACKEND is not configured/);
});

for (const status of [401, 403, 404, 500]) {
  test(`reports HTTP ${status} when the backend response is not JSON`, async context => {
    configureEnvironment(context, { BACKEND: 'http://localhost:8181' });
    context.mock.method(global, 'fetch', async () => ({
      status,
      json: async () => { throw new SyntaxError('Unexpected end of JSON input'); },
    }));
    await assert.rejects(apiRequest('player/login', 'POST', {}), error => {
      assert.match(error.message, /Backend request to \/player\/login/);
      assert.ok(error.message.includes(`HTTP ${status}`));
      if (status === 401 || status === 403) assert.match(error.message, /BACKEND configuration/);
      if (status === 404) assert.match(error.message, /route prefix/);
      return true;
    });
  });
}

test('rejects a JSON null response before callers access its fields', async context => {
  configureEnvironment(context, { BACKEND: 'http://localhost:8181' });
  context.mock.method(global, 'fetch', async () => ({ status: 200, json: async () => null }));
  await assert.rejects(apiRequest('player/login'), /invalid response \(HTTP 200\)/);
});
