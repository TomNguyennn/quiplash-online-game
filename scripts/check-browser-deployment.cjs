'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { chromium } = require('playwright-core');

const gameUrl = 'https://comp3207-quiplash-516020.nw.r.appspot.com';

async function createPlayer(browser) {
  const username = `qa${randomBytes(4).toString('hex')}`;
  const password = randomBytes(18).toString('base64url');
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(120000);
  page.on('pageerror', error => console.error(`${username}: page error: ${error.message}`));
  page.on('response', response => {
    if (response.url().includes('/auth/')) console.log(`${username}: ${new URL(response.url()).pathname} HTTP ${response.status()}`);
  });
  await page.goto(gameUrl);
  console.log(`${username}: page loaded`);
  await page.waitForFunction(() => window.app?.connected);
  await page.waitForFunction(() => !app.recoveryPending);
  assert.equal(await page.evaluate(() => app.recoveryMessage), '');
  console.log(`${username}: socket connected`);
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForFunction(() => app.authMessage || !app.authPending);
  assert.match(await page.evaluate(() => app.authMessage), /Account created/);
  console.log(`${username}: account created`);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  try {
    await page.waitForFunction(() => app.authenticated || (!app.authPending && app.authMessage));
  } catch (error) {
    console.error(`${username}: login state`, await page.evaluate(() => ({
      connected: app.connected, authPending: app.authPending, authMessage: app.authMessage,
      recoveryMessage: app.recoveryMessage, socketConnected: socket.connected,
    })));
    throw error;
  }
  assert.equal(await page.evaluate(() => app.authenticated), true);
  console.log(`${username}: logged in`);
  return { username, context, page };
}

async function submitPrompt(player, text) {
  if (await player.page.evaluate(() => app.game.phase !== 'lobby')) {
    await player.page.getByRole('button', { name: 'Suggest a prompt' }).click();
  }
  await player.page.getByLabel('Your prompt').fill(text);
  await player.page.getByLabel('Tags').fill('funny, game');
  await player.page.getByRole('button', { name: 'Submit prompt' }).click();
  await player.page.waitForFunction(() => !app.isPending('prompt:submit'));
  assert.equal(await player.page.evaluate(() => app.gameMessage), 'Prompt submitted.');
  console.log(`${player.username}: prompt submitted`);
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const players = [];
  try {
    for (let index = 0; index < 3; index += 1) players.push(await createPlayer(browser));
    const host = players[0].page;
    await host.getByRole('button', { name: 'Create a room' }).click();
    await host.waitForFunction(() => app.roomJoined);
    console.log('Host created room.');
    const code = await host.evaluate(() => app.roomCode);
    assert.match(code, /^[A-Z2-9]{6}$/);
    for (const player of players.slice(1)) {
      await player.page.getByLabel('Room code').fill(code);
      await player.page.getByRole('button', { name: 'Join a room' }).click();
      await player.page.waitForFunction(() => app.roomJoined);
      console.log(`${player.username}: joined room`);
    }
    const displayContext = await browser.newContext();
    const display = await displayContext.newPage();
    display.setDefaultTimeout(90000);
    await display.goto(gameUrl + '/display');
    await display.getByLabel('Room code').fill(code);
    await display.getByRole('button', { name: 'Show this room' }).click();
    await display.waitForFunction(() => displayApp.game?.players?.length === 3);
    console.log('Display joined room.');
    for (const player of players) {
      await submitPrompt(player, `What would ${player.username} say to a dancing pigeon?`);
    }
    console.log(`Browser lobby ready: ${code}; three isolated players and display joined.`);
    await host.getByRole('button', { name: 'Start game' }).click();
    await host.waitForFunction(() => app.game.phase === 'answers' || app.game.promptShortage);
    assert.equal(await host.evaluate(() => app.game.promptShortage), null);
    for (let round = 1; round <= 3; round += 1) {
      await host.waitForFunction(expected => app.game.phase === 'answers' && app.game.round === expected, round);
      for (const player of players) {
        await player.page.waitForFunction(expected => app.game.phase === 'answers' && app.game.round === expected, round);
        const assignedPrompts = await player.page.evaluate(() => app.privateState.prompts.map(prompt => prompt.id));
        for (const promptId of assignedPrompts) {
          const prompt = player.page.locator('form.task-card').first();
          await prompt.getByRole('textbox').fill(`A very funny answer from ${player.username}`);
          await prompt.getByRole('button', { name: 'Submit answer' }).click();
          await player.page.waitForFunction(id => !app.privateState.prompts.some(prompt => prompt.id === id), promptId);
          console.log(`${player.username}: answered ${promptId}`);
        }
      }
      await host.waitForFunction(() => app.game.phase === 'voting');
      while (await host.evaluate(() => !['scores', 'game-over'].includes(app.game.phase))) {
        const promptId = await host.evaluate(() => app.game.prompt?.id);
        for (const player of players) {
          await player.page.waitForFunction(id => app.game.phase === 'voting' && app.game.prompt?.id === id, promptId);
          if (await player.page.evaluate(() => app.game.prompt.answerers.includes(app.username))) continue;
          await player.page.locator('button.answer-choice').first().click();
          await player.page.waitForFunction(() => app.privateState.hasVoted);
        }
        await host.getByRole('button', { name: 'Reveal results' }).click();
        await host.waitForFunction(() => app.game.phase === 'results');
        await host.getByRole('button', { name: /Next prompt|Next round|Show final results/ }).click();
        await host.waitForFunction(() => app.game.phase !== 'results');
      }
      console.log(`Round ${round} completed.`);
      if (round < 3) {
        await host.getByRole('button', { name: 'Next round' }).click();
        await host.waitForFunction(expected =>
          (app.game.round === expected && app.game.phase === 'answers') ||
          (app.game.promptShortage && !sessionStorage.getItem('quiplash:pending-round-operation')),
        round + 1);
        const missing = await host.evaluate(() => app.game.promptShortage?.count || 0);
        for (let index = 0; index < missing; index += 1) {
          const player = players[index % players.length];
          await submitPrompt(player, `What would ${player.username} do with dancing penguin ${index + 1} in round ${round + 1}?`);
        }
        if (missing) await host.getByRole('button', { name: 'Next round' }).click();
        await host.waitForFunction(expected => app.game.round === expected && app.game.phase === 'answers', round + 1);
      }
    }
    await host.waitForFunction(() => app.game.phase === 'game-over');
    await display.waitForFunction(() => displayApp.game?.phase === 'game-over');
    console.log('Three-round game completed with a deployed display and durable final scores.');
    await displayContext.close();
  } catch (error) {
    for (const player of players) {
      console.error(`${player.username}: state`, await player.page.evaluate(() => ({
        phase: app.game.phase, round: app.game.round, prompts: app.privateState.prompts,
        message: app.gameMessage, connected: app.connected, roomJoined: app.roomJoined,
      })).catch(() => 'page unavailable'));
    }
    throw error;
  } finally {
    for (const player of players) await player.context.close();
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
