'use strict';

require('dotenv').config();

const REQUIRED_VALUES = [
  'AZURE_COSMOS_DB_CONNECTION_STRING',
  'DATABASE_NAME',
  'SESSION_JWT_SECRET',
  'APP_ORIGIN',
  'REDIS_URL',
  'AZURE_FUNCTIONS_ENDPOINT',
  'AZURE_FUNCTION_API_KEY',
  'SERVICE_IDENTITY_SECRET',
  'AZURE_OPENAI_ENDPOINT',
  'AZURE_OPENAI_API_KEY',
  'AZURE_OPENAI_API_VERSION',
  'AZURE_OPENAI_MODEL',
];

function findMissingValues(environment) {
  return REQUIRED_VALUES.filter(name => !environment[name]?.trim());
}

function isSecureWebUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidApplicationOrigin(value) {
  try {
    const origin = new URL(value);
    return (origin.origin === value) && (origin.protocol === 'https:' || origin.protocol === 'http:');
  } catch {
    return false;
  }
}

function hasAllowedProtocol(value, protocols) {
  try {
    return protocols.includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function findInvalidValues(environment) {
  const invalid = [];
  if (environment.SESSION_JWT_SECRET && Buffer.byteLength(environment.SESSION_JWT_SECRET, 'utf8') < 32) {
    invalid.push('SESSION_JWT_SECRET (must be at least 32 bytes)');
  }
  if (environment.SERVICE_IDENTITY_SECRET && Buffer.byteLength(environment.SERVICE_IDENTITY_SECRET, 'utf8') < 32) {
    invalid.push('SERVICE_IDENTITY_SECRET (must be at least 32 bytes)');
  }
  console.log('APP_ORIGIN:', environment.APP_ORIGIN);
  if (environment.APP_ORIGIN && !isValidApplicationOrigin(environment.APP_ORIGIN)) {
    invalid.push('APP_ORIGIN (must be an exact HTTPS origin)');
  }
  const backend = environment.AZURE_FUNCTIONS_ENDPOINT || environment.BACKEND;
  if (backend && !isSecureWebUrl(backend)) {
    invalid.push('AZURE_FUNCTIONS_ENDPOINT (must use HTTPS)');
  }
  if (environment.AZURE_OPENAI_ENDPOINT && !isSecureWebUrl(environment.AZURE_OPENAI_ENDPOINT)) {
    invalid.push('AZURE_OPENAI_ENDPOINT (must use HTTPS)');
  }
  if (environment.REDIS_URL && !hasAllowedProtocol(environment.REDIS_URL, ['redis:', 'rediss:'])) {
    invalid.push('REDIS_URL (must use redis:// or rediss://)');
  }
  return invalid;
}

function runPreflight(environment = process.env) {
  const missing = findMissingValues(environment);
  const invalid = findInvalidValues(environment);
  if (missing.length || invalid.length) {
    console.error('Deployment preflight failed. Configure these names in the runtime environment:');
    for (const name of missing) console.error(`  Missing: ${name}`);
    for (const name of invalid) console.error(`  Invalid: ${name}`);
    process.exitCode = 1;
    return;
  }
  console.log('Deployment preflight passed. Required values are present and URL/secret formats are valid.');
  console.log('Confirm the Function App has the matching SERVICE_IDENTITY_SECRET and AZURE_FUNCTION_API_KEY before deployment.');
}

if (require.main === module) runPreflight();

module.exports = { findMissingValues, findInvalidValues, runPreflight };
