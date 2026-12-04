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
    data = null;
  }
  return { response, data };
}

module.exports = apiRequest;
