'use strict';

async function apiRequest(route, method = 'GET', body) {
  const base = process.env.BACKEND?.trim();
  if (!base) throw new Error('BACKEND is not configured');
  const endpoint = new URL(base);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('BACKEND must not include credentials, query parameters, or fragments');
  }
  const key = process.env.AZURE_FUNCTION_API_KEY?.trim();
  if (!local && endpoint.protocol !== 'https:') throw new Error('Remote BACKEND must use HTTPS');
  if (!local && !key) throw new Error('AZURE_FUNCTION_API_KEY is not configured');

  const response = await fetch(`${base.replace(/\/$/, '')}/${route.replace(/^\//, '')}`, {
    method,
    redirect: 'error',
    headers: {
      ...(!local ? { 'x-functions-key': key } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });

  let data;
  try {
    data = await response.json();
  } catch {
    throw invalidResponse(route, response.status);
  }
  if (data === null) throw invalidResponse(route, response.status);
  return { response, data };
}

function invalidResponse(route, status) {
  let guidance = 'The backend must return a JSON response.';
  if (status === 401 || status === 403) guidance = 'The backend denied access. Check the BACKEND configuration and AZURE_FUNCTION_API_KEY.';
  if (status === 404) guidance = 'Check the backend base URL and route prefix.';
  return new Error(`Backend request to /${route.replace(/^\//, '')} returned an invalid response (HTTP ${status}). ${guidance}`);
}

module.exports = apiRequest;
