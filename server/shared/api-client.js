'use strict';

async function apiRequest(route, method = 'GET', body) {
  const base = process.env.BACKEND;
  if (!base) throw new Error('BACKEND is not configured');

  const response = await fetch(`${base.replace(/\/$/, '')}/${route.replace(/^\//, '')}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(process.env.FUNCTION_KEY ? { 'x-functions-key': process.env.FUNCTION_KEY } : {}),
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
