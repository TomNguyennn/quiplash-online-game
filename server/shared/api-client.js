'use strict';

async function apiRequest(route, method = 'GET', body) {
  const base = process.env.BACKEND?.trim();
  if (!base) throw new Error('BACKEND is not configured');

  const response = await fetch(`${base.replace(/\/$/, '')}/${route.replace(/^\//, '')}`, {
    method,
    headers: {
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
  if (status === 401 || status === 403) guidance = 'The backend denied access. Check the BACKEND configuration.';
  if (status === 404) guidance = 'Check the backend base URL and route prefix.';
  return new Error(`Backend request to /${route.replace(/^\//, '')} returned an invalid response (HTTP ${status}). ${guidance}`);
}

module.exports = apiRequest;
