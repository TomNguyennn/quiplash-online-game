const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash, createHmac } = require('node:crypto');
const apiRequest = require('../server/shared/api-client');

test('sends the Azure Function key only in the header and rejects redirects', async context => {
  configureEnvironment(context, { AZURE_FUNCTIONS_ENDPOINT: 'https://example.azurewebsites.net/', AZURE_FUNCTION_API_KEY: 'test-key' });
  context.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://example.azurewebsites.net/player/login');
    assert.equal(options.headers['x-functions-key'], 'test-key');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['Content-Type'], 'application/json');
    return { json: async () => ({ result: true }) };
  });
  await apiRequest('player/login', 'POST', { username: 'Alice' });
});

test('adds transaction idempotency headers without replacing the Azure Function key', async context => {
  configureEnvironment(context, { AZURE_FUNCTIONS_ENDPOINT: 'https://example.azurewebsites.net', AZURE_FUNCTION_API_KEY: 'test-key' });
  context.mock.method(global, 'fetch', async (_url, options) => {
    assert.equal(options.headers['x-functions-key'], 'test-key');
    assert.equal(options.headers['Idempotency-Key'], 'operation-key-0001');
    return { json: async () => ({ result: true }) };
  });

  await apiRequest('prompt/create', 'POST', { text: 'A valid prompt.' }, {
    'Idempotency-Key': 'operation-key-0001',
  });
});

test('signs the exact request body and route with the server identity secret', async context => {
  const secret = 'service-identity-test-secret-32-bytes';
  configureEnvironment(context, {
    AZURE_FUNCTIONS_ENDPOINT: 'https://example.azurewebsites.net',
    AZURE_FUNCTION_API_KEY: 'test-key',
    SERVICE_IDENTITY_SECRET: secret,
  });
  const body = { username: 'Alice', add_to_score: 10 };
  context.mock.method(global, 'fetch', async (_url, options) => {
    const [timestamp, encodedUsername, signature] = options.headers['X-Quiplash-Service-Identity'].split('.');
    assert.equal(Buffer.from(encodedUsername, 'base64url').toString(), 'Alice');
    const bodyDigest = createHash('sha256').update(options.body).digest('hex');
    const message = ['PUT', 'player/update', 'score-operation-0001', timestamp,
      'alice', bodyDigest].join('\n');
    const expected = createHmac('sha256', secret).update(message).digest('base64url');
    assert.equal(signature, expected);
    return { json: async () => ({ result: true, msg: 'OK' }) };
  });

  await apiRequest('player/update', 'PUT', body,
    { 'Idempotency-Key': 'score-operation-0001' }, 'Alice');
});

test('refuses signed backend mutations when the service secret is missing', async context => {
  configureEnvironment(context, { AZURE_FUNCTIONS_ENDPOINT: 'http://localhost:8181' });
  await assert.rejects(
    apiRequest('player/update', 'PUT', { username: 'Alice' },
      { 'Idempotency-Key': 'score-operation-0001' }, 'Alice'),
    /SERVICE_IDENTITY_SECRET must contain at least 32 bytes/,
  );
});

test('refuses a remote backend without a Function key', async context => {
  configureEnvironment(context, { AZURE_FUNCTIONS_ENDPOINT: 'https://example.azurewebsites.net' });
  await assert.rejects(apiRequest('player/login'), /AZURE_FUNCTION_API_KEY is not configured/);
});

test('refuses to send a Function key over remote HTTP', async context => {
  configureEnvironment(context, { AZURE_FUNCTIONS_ENDPOINT: 'http://example.azurewebsites.net', AZURE_FUNCTION_API_KEY: 'test-key' });
  await assert.rejects(apiRequest('player/login'), /must use HTTPS/);
});

function configureEnvironment(context, values) {
  for (const name of ['BACKEND', 'AZURE_FUNCTIONS_ENDPOINT', 'AZURE_FUNCTION_API_KEY', 'SERVICE_IDENTITY_SECRET']) {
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
    configureEnvironment(context, { AZURE_FUNCTIONS_ENDPOINT: backend, AZURE_FUNCTION_API_KEY: 'test-key' });
    context.mock.method(global, 'fetch', async (url, options) => {
      assert.equal(url, 'http://localhost:8181/player/login');
      assert.equal(options.headers['x-functions-key'], undefined);
      return { json: async () => ({ result: true }) };
    });
    await apiRequest('/player/login');
  });
}

test('rejects requests when the Azure Functions endpoint is missing', async context => {
  configureEnvironment(context, {});
  await assert.rejects(apiRequest('player/login'), /AZURE_FUNCTIONS_ENDPOINT is not configured/);
});

for (const status of [401, 403, 404, 500]) {
  test(`reports HTTP ${status} when the backend response is not JSON`, async context => {
    configureEnvironment(context, { AZURE_FUNCTIONS_ENDPOINT: 'http://localhost:8181' });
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
  configureEnvironment(context, { AZURE_FUNCTIONS_ENDPOINT: 'http://localhost:8181' });
  context.mock.method(global, 'fetch', async () => ({ status: 200, json: async () => null }));
  await assert.rejects(apiRequest('player/login'), /invalid response \(HTTP 200\)/);
});
