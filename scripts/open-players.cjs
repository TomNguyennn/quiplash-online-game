'use strict';

const { chromium } = require('playwright-core');

const DEFAULT_GAME_URL = 'https://comp3207-quiplash-516020.nw.r.appspot.com';
const REQUEST_TIMEOUT = 35000;

function createPlayers() {
  return [...'abcdefghi'].map(letter => ({
    username: letter.repeat(5),
    password: letter.repeat(10),
  }));
}

async function registerPlayer(page, credentials) {
  const result = await page.evaluate(async credentials => {
    const response = await fetch('/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Quiplash-Request': '1' },
      body: JSON.stringify(credentials),
    });
    return response.json();
  }, credentials);
  if (!result?.ok && result?.message !== 'Username already exists.') {
    throw new Error(result?.message || 'Registration failed.');
  }
}

async function openPlayer(context, gameUrl, credentials) {
  const page = await context.newPage();
  await page.goto(gameUrl);
  await page.waitForFunction(() => window.socket?.connected);
  await registerPlayer(page, credentials);
  await page.getByLabel('Username', { exact: true }).fill(credentials.username);
  await page.getByLabel('Password', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.waitForFunction(() => app.authenticated || Boolean(app.authMessage));
  const outcome = await page.evaluate(() => ({
    authenticated: app.authenticated, message: app.authMessage,
  }));
  if (!outcome.authenticated) throw new Error(outcome.message || 'Login failed.');
  await page.waitForFunction(() => Boolean(app.privateState.role));
  const role = await page.evaluate(() => app.privateState.role);
  await page.evaluate(username => { document.title = `Playing as ${username}`; }, credentials.username);
  console.log(`${credentials.username}: logged in as ${role}`);
}

async function main() {
  const gameUrl = process.argv[2] || DEFAULT_GAME_URL;
  const response = await fetch(gameUrl, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Game returned HTTP ${response.status}: ${gameUrl}`);

  const browser = await chromium.launch({ channel: 'msedge', headless: false });
  const context = await browser.newContext();
  context.setDefaultTimeout(REQUEST_TIMEOUT);
  process.once('SIGINT', () => { void browser.close(); });
  console.log('Opening nine valid accounts; four-character usernames are excluded.');
  for (const credentials of createPlayers()) {
    if (!browser.isConnected()) break;
    try {
      await openPlayer(context, gameUrl, credentials);
    } catch (error) {
      console.error(`${credentials.username}: ${error.message}`);
      process.exitCode = 1;
    }
  }
  console.log('Tabs remain open for play. Close the browser or press Ctrl+C to disconnect.');
}

if (require.main === module) {
  main().catch(error => {
    console.error(`Could not open players: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { createPlayers, registerPlayer };
