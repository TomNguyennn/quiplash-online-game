'use strict';

async function apiRequest(route, method = 'GET', body) {
  const azureEndpoint = process.env.AZURE_FUNCTIONS_ENDPOINT?.trim();
  const base = azureEndpoint || process.env.BACKEND;
  if (!base) throw new Error('BACKEND or AZURE_FUNCTIONS_ENDPOINT is not configured');
  const functionKey = azureEndpoint && process.env.AZURE_FUNCTION_API_KEY;

  const response = await fetch(`${base.replace(/\/$/, '')}/${route.replace(/^\//, '')}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(functionKey ? { 'x-functions-key': functionKey } : {}),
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
  if (status === 401 || status === 403) guidance = 'Check the Azure Functions endpoint and API key configuration.';
  if (status === 404) guidance = 'Check the backend base URL and route prefix.';
  return new Error(`Backend request to /${route.replace(/^\//, '')} returned an invalid response (HTTP ${status}). ${guidance}`);
}

module.exports = apiRequest;
