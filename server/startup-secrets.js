'use strict';

const { SecretManagerServiceClient } = require('@google-cloud/secret-manager');

async function loadStartupSecrets(environment = process.env, createClient = () => new SecretManagerServiceClient()) {
  const names = ['AZURE_OPENAI_API_KEY'];
  if (environment.AZURE_FUNCTIONS_ENDPOINT?.trim()) names.push('AZURE_FUNCTION_API_KEY');
  const configured = names.filter(name => environment[`${name}_SECRET_VERSION`]);
  if (!configured.length) return;

  const client = createClient();
  try {
    for (const name of configured) {
      try {
        const [version] = await client.accessSecretVersion({ name: environment[`${name}_SECRET_VERSION`] });
        const value = Buffer.from(version.payload?.data || []).toString('utf8');
        if (!value.trim()) throw new Error('Empty secret');
        environment[name] = value;
      } catch {
        throw new Error(`Unable to load ${name} from Secret Manager; check the version and runtime identity permissions.`);
      }
    }
  } finally {
    await client.close();
  }
}

module.exports = { loadStartupSecrets };
