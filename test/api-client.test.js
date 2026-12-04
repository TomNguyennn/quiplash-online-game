const assert = require('node:assert/strict');
const { test } = require('node:test');
const apiRequest = require('../server/shared/api-client');

for (const backend of ['http://localhost:8181', 'http://localhost:8181/']) {
  test(`requests the configured backend ${backend}`, async context => {
    const originalBackend = process.env.BACKEND;
    context.after(() => {
      if (originalBackend === undefined) delete process.env.BACKEND;
      else process.env.BACKEND = originalBackend;
    });
    process.env.BACKEND = backend;
    context.mock.method(global, 'fetch', async url => {
      assert.equal(url, 'http://localhost:8181/player/login');
      return { json: async () => ({ result: true }) };
    });

    await apiRequest('/player/login');
  });
}

test('rejects requests when BACKEND is missing', async context => {
  const originalBackend = process.env.BACKEND;
  context.after(() => {
    if (originalBackend === undefined) delete process.env.BACKEND;
    else process.env.BACKEND = originalBackend;
  });
  delete process.env.BACKEND;

  await assert.rejects(apiRequest('player/login'), /BACKEND is not configured/);
});
