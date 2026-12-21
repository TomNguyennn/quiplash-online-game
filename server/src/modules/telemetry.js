'use strict';

const SAFE_FIELDS = new Set([
  'operation', 'outcome', 'statusCode', 'attempt', 'durationMs', 'count', 'retryAfterMs',
]);

function record(event, values = {}) {
  const entry = { timestamp: new Date().toISOString(), event };
  for (const [name, value] of Object.entries(values)) {
    if (!SAFE_FIELDS.has(name) || !isSafeValue(name, value)) continue;
    entry[name] = name === 'durationMs' ? Math.max(0, Math.round(value)) : value;
  }
  console.info(JSON.stringify(entry));
}

function isSafeValue(name, value) {
  if (name === 'durationMs') return Number.isFinite(value) && value >= 0;
  return typeof value === 'string' && /^[a-z0-9_./:-]{1,64}$/i.test(value) ||
    Number.isSafeInteger(value) && value >= 0;
}

module.exports = { record };
