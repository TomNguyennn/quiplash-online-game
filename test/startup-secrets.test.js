const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadStartupSecrets } = require('../server/startup-secrets');

test('local configuration does not create a cloud client', async () => {
  const environment = { AZURE_OPENAI_API_KEY: 'local' };
  await loadStartupSecrets(environment, () => { throw new Error('Unexpected cloud request'); });
  assert.equal(environment.AZURE_OPENAI_API_KEY, 'local');
});

test('a configured secret replaces a local key and closes its client', async () => {
  const environment = { AZURE_OPENAI_API_KEY: 'local', AZURE_OPENAI_API_KEY_SECRET_VERSION: 'projects/project/secrets/key/versions/1' };
  let closed = false;
  await loadStartupSecrets(environment, () => ({
    accessSecretVersion: async ({ name }) => {
      assert.equal(name, environment.AZURE_OPENAI_API_KEY_SECRET_VERSION);
      return [{ payload: { data: Buffer.from('cloud') } }];
    },
    close: async () => { closed = true; },
  }));
  assert.equal(environment.AZURE_OPENAI_API_KEY, 'cloud');
  assert.equal(environment.AZURE_FUNCTION_API_KEY, undefined);
  assert.equal(closed, true);
});

test('secret failures reject without leaking the provider error', async () => {
  await assert.rejects(loadStartupSecrets({ AZURE_OPENAI_API_KEY_SECRET_VERSION: 'missing' }, () => ({
    accessSecretVersion: async () => { throw new Error('sensitive provider details'); },
    close: async () => {},
  })), { message: 'Unable to load AZURE_OPENAI_API_KEY from Secret Manager; check the version and runtime identity permissions.' });
});
