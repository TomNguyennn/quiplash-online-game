'use strict';

const { SecretManagerServiceClient } = require('@google-cloud/secret-manager');
const { spawn } = require('node:child_process');

async function start() {
  const bindings = JSON.parse(process.env.SECRET_MANAGER_BINDINGS || '{}');
  if (Object.keys(bindings).length) {
    const client = new SecretManagerServiceClient();
    try {
      for (const [environmentName, secretName] of Object.entries(bindings)) {
        const [version] = await client.accessSecretVersion({ name: `${secretName}/versions/latest` });
        process.env[environmentName] = version.payload.data.toString('utf8');
      }
    } finally {
      await client.close();
    }
  }

  const child = spawn(process.execPath, ['app.js'], { stdio: 'inherit', env: process.env });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => child.kill(signal));
  child.once('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exitCode = code ?? 1;
  });
}

start().catch(error => {
  console.error('Could not load application secrets from Secret Manager.');
  console.error(error.message);
  process.exitCode = 1;
});
