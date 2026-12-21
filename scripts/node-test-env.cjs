'use strict';

Object.assign(process.env, {
  AZURE_COSMOS_DB_CONNECTION_STRING: 'AccountEndpoint=https://cosmos.test.invalid/;AccountKey=dGVzdC1rZXk=;',
  DATABASE_NAME: 'quiplash_test',
  SESSION_JWT_SECRET: 'test-session-jwt-secret-with-more-than-32-bytes',
  APP_ORIGIN: 'https://quiplash.test',
  REDIS_URL: '',
  AZURE_FUNCTIONS_ENDPOINT: '',
  BACKEND: '',
  AZURE_FUNCTION_API_KEY: '',
  SERVICE_IDENTITY_SECRET: '',
  AZURE_OPENAI_ENDPOINT: '',
  AZURE_OPENAI_API_KEY: '',
  AZURE_OPENAI_API_VERSION: '',
  AZURE_OPENAI_MODEL: '',
});
