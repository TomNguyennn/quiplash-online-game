'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { findInvalidValues, findMissingValues } = require('../scripts/deployment-preflight.cjs');

function validEnvironment() {
  return {
    AZURE_COSMOS_DB_CONNECTION_STRING: 'AccountEndpoint=https://cosmos.example;AccountKey=secret;',
    DATABASE_NAME: 'quiplash',
    SESSION_JWT_SECRET: 'a'.repeat(32),
    APP_ORIGIN: 'https://quiplash.example',
    REDIS_URL: 'rediss://redis.example:6380',
    AZURE_FUNCTIONS_ENDPOINT: 'https://functions.example',
    AZURE_FUNCTION_API_KEY: 'function-key',
    SERVICE_IDENTITY_SECRET: 'b'.repeat(32),
    AZURE_OPENAI_ENDPOINT: 'https://ai.example',
    AZURE_OPENAI_API_KEY: 'ai-key',
    AZURE_OPENAI_API_VERSION: '2024-12-01-preview',
    AZURE_OPENAI_MODEL: 'test-deployment',
  };
}

test('deployment preflight accepts complete secure runtime settings', () => {
  const environment = validEnvironment();

  assert.deepEqual(findMissingValues(environment), []);
  assert.deepEqual(findInvalidValues(environment), []);
});

test('deployment preflight reports missing names without reading their values', () => {
  const environment = validEnvironment();
  delete environment.REDIS_URL;
  delete environment.SERVICE_IDENTITY_SECRET;

  assert.deepEqual(findMissingValues(environment), ['REDIS_URL', 'SERVICE_IDENTITY_SECRET']);
  assert.deepEqual(findInvalidValues(environment), []);
});

test('deployment preflight rejects insecure origins and short signing secrets', () => {
  const environment = validEnvironment();
  environment.APP_ORIGIN = 'http://quiplash.example';
  environment.SESSION_JWT_SECRET = 'short';
  environment.REDIS_URL = 'http://redis.example';

  assert.deepEqual(findInvalidValues(environment), [
    'SESSION_JWT_SECRET (must be at least 32 bytes)',
    'APP_ORIGIN (must be an exact HTTPS origin)',
    'REDIS_URL (must use redis:// or rediss://)',
  ]);
});
