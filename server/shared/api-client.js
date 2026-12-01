'use strict';

async function apiRequest(route, method = 'GET', body) {
  const base = process.env.BACKEND;
  if (!base) throw new Error('BACKEND is not configured');
  const functionKey = process.env.AZURE_FUNCTION_API_KEY || process.env.FUNCTION_KEY;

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
