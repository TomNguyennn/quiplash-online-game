'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { record } = require('../server/src/modules/telemetry');

test('structured telemetry keeps safe operation data and drops identifying values', context => {
  let output;
  context.mock.method(console, 'info', value => { output = value; });

  record('room_operation', {
    operation: 'answer:submit',
    outcome: 'conflict',
    statusCode: 409,
    durationMs: 12.6,
    username: 'Alice',
    token: 'secret-token',
  });

  const event = JSON.parse(output);
  assert.equal(event.event, 'room_operation');
  assert.equal(event.operation, 'answer:submit');
  assert.equal(event.durationMs, 13);
  assert.equal('username' in event, false);
  assert.equal('token' in event, false);
});

test('structured telemetry retains safe HTTP route names', context => {
  let output;
  context.mock.method(console, 'info', value => { output = value; });
  record('api_request', { operation: 'POST:/rooms/ABCD/join', statusCode: 200 });
  assert.equal(JSON.parse(output).operation, 'POST:/rooms/ABCD/join');
});
