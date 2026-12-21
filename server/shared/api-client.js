'use strict';

const { createHash, createHmac } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const telemetry = require('../src/modules/telemetry');

async function apiRequest(route, method = 'GET', body, additionalHeaders = {}, serviceIdentity) {
  const base = (process.env.AZURE_FUNCTIONS_ENDPOINT || process.env.BACKEND)?.trim();
  if (!base) throw new Error('AZURE_FUNCTIONS_ENDPOINT is not configured');
  const endpoint = new URL(base);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('BACKEND must not include credentials, query parameters, or fragments');
  }
  const key = process.env.AZURE_FUNCTION_API_KEY?.trim();
  if (!local && endpoint.protocol !== 'https:') throw new Error('Remote BACKEND must use HTTPS');
  if (!local && !key) throw new Error('AZURE_FUNCTION_API_KEY is not configured');

  const requestBody = body === undefined ? undefined : JSON.stringify(body);
  const requestRoute = route.replace(/^\//, '');
  const identityHeaders = serviceIdentity
    ? signServiceIdentity(method, requestRoute, requestBody, serviceIdentity,
      additionalHeaders['Idempotency-Key'])
    : {};
  const startedAt = performance.now();
  try {
    const response = await fetch(`${base.replace(/\/$/, '')}/${requestRoute}`, {
      method,
      redirect: 'error',
      headers: {
        ...(!local ? { 'x-functions-key': key } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...additionalHeaders,
        ...identityHeaders,
      },
      ...(requestBody === undefined ? {} : { body: requestBody }),
      signal: AbortSignal.timeout(15000),
    });

    let data;
    try {
      data = await response.json();
    } catch {
      throw invalidResponse(route, response.status);
    }
    if (data === null) throw invalidResponse(route, response.status);
    telemetry.record('backend_request', {
      operation: requestRoute,
      outcome: response.ok ? 'success' : 'failure',
      statusCode: response.status,
      durationMs: performance.now() - startedAt,
    });
    return { response, data };
  } catch (error) {
    telemetry.record('backend_request', {
      operation: requestRoute,
      outcome: 'error',
      durationMs: performance.now() - startedAt,
    });
    throw error;
  }
}

function signServiceIdentity(method, route, requestBody, identity, idempotencyKey) {
  const secret = process.env.SERVICE_IDENTITY_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error('SERVICE_IDENTITY_SECRET must contain at least 32 bytes');
  }
  if (typeof requestBody !== 'string' || typeof identity !== 'string' || !identity.trim() ||
      typeof idempotencyKey !== 'string' || !idempotencyKey) {
    throw new Error('A request body, service identity, and idempotency key are required');
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const username = identity.trim();
  const bodyDigest = createHash('sha256').update(requestBody).digest('hex');
  const message = [method.toUpperCase(), route, idempotencyKey, timestamp,
    username.toLowerCase(), bodyDigest].join('\n');
  const signature = createHmac('sha256', secret).update(message).digest('base64url');
  const encodedIdentity = Buffer.from(username, 'utf8').toString('base64url');
  return { 'X-Quiplash-Service-Identity': `${timestamp}.${encodedIdentity}.${signature}` };
}

function invalidResponse(route, status) {
  let guidance = 'The backend must return a JSON response.';
  if (status === 401 || status === 403) guidance = 'The backend denied access. Check the BACKEND configuration and AZURE_FUNCTION_API_KEY.';
  if (status === 404) guidance = 'Check the backend base URL and route prefix.';
  return new Error(`Backend request to /${route.replace(/^\//, '')} returned an invalid response (HTTP ${status}). ${guidance}`);
}

module.exports = apiRequest;
