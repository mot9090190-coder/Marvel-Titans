import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const pageErrors = [];
const consoleErrors = [];
const failedRequests = [];
await page.route('**/npm/three@0.160.0/**', route => { const url = new URL(route.request().url()); const relative = url.pathname.split('/three@0.160.0/')[1]; const file = path.resolve('node_modules/three', relative); return fs.existsSync(file) ? route.fulfill({ path: file }) : route.continue(); });
await page.route('**/npm/cannon-es@0.20.0/**', route => { const url = new URL(route.request().url()); const relative = url.pathname.split('/cannon-es@0.20.0/')[1]; const file = path.resolve('node_modules/cannon-es', relative); return fs.existsSync(file) ? route.fulfill({ path: file }) : route.continue(); });
await page.route('https://cdn.socket.io/4.8.1/socket.io.esm.min.js', route => { const file = path.resolve('node_modules/socket.io/client-dist/socket.io.esm.min.js'); return fs.existsSync(file) ? route.fulfill({ path: file }) : route.continue(); });
page.on('pageerror', error => pageErrors.push(error.message));
page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
page.on('requestfailed', request => failedRequests.push(request.url() + ' :: ' + request.failure()?.errorText));

try {
  await page.goto('http://127.0.0.1:10000/?qa=1', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => !!window.__FUZZY_QA__, null, { timeout: 90000 }).catch(error => { throw new Error(error.message + '\\nPage errors: ' + pageErrors.join(' | ') + '\\nConsole errors: ' + consoleErrors.join(' | ') + '\\nFailed requests: ' + failedRequests.join(' | ')); });
  await page.evaluate(async () => { await window.__FUZZY_QA__.start(); });
  await page.waitForFunction(() => window.__FUZZY_QA__?.state().ready, null, { timeout: 90000 });

  const spawned = await page.evaluate(() => window.__FUZZY_QA__.state());
  if (!spawned.skeleton || spawned.fallbackVisible) {
    throw new Error('Skeleton must be the first visible character model; fallback model was visible.');
  }

  await page.waitForFunction(() => {
    const bots = window.__FUZZY_QA__?.state().bots || [];
    return bots.length >= 3 && bots.every(bot => bot.aiTicks > 0);
  }, null, { timeout: 10000 });

  await page.evaluate(() => window.__FUZZY_QA__.freezeBots());
  const playerStart = await page.evaluate(() => window.__FUZZY_QA__.state());
  await page.evaluate(() => window.__FUZZY_QA__.setMove(0, 1));
  await page.waitForTimeout(1100);
  await page.evaluate(() => window.__FUZZY_QA__.setMove(0, 0));
  const playerMoved = await page.evaluate(() => window.__FUZZY_QA__.state());
  if (Math.hypot(playerMoved.x - playerStart.x, playerMoved.z - playerStart.z) < 1.0) {
    throw new Error('Player movement failed: ' + JSON.stringify({start: playerStart, end: playerMoved}));
  }

  await page.evaluate(() => window.__FUZZY_QA__.unfreezeBots());
  const botsBefore = await page.evaluate(() => window.__FUZZY_QA__.state().bots);
  await page.waitForTimeout(1100);
  const botsAfter = await page.evaluate(() => window.__FUZZY_QA__.state().bots);
  const botMoved = botsAfter.some(bot => {
    const before = botsBefore.find(item => item.id === bot.id);
    return before && Math.hypot(bot.x - before.x, bot.z - before.z) > 0.35;
  });
  if (!botMoved) throw new Error('NPC movement failed: ' + JSON.stringify({before: botsBefore, after: botsAfter}));
  await page.evaluate(() => window.__FUZZY_QA__.freezeBots());

  const distantStrike = await page.evaluate(() => window.__FUZZY_QA__.strikeAtDistance(3.5));
  if (distantStrike > 0) throw new Error('Punch connected from too far away: ' + distantStrike);
  await page.waitForTimeout(400);
  const closeStrike = await page.evaluate(() => window.__FUZZY_QA__.strikeAtDistance(1.4));
  if (closeStrike <= 0) throw new Error('Close-range punch did not connect: ' + closeStrike);

  await page.evaluate(() => window.__FUZZY_QA__.forceDown());
  await page.waitForFunction(() => {
    const s = window.__FUZZY_QA__?.state();
    return s && s.upY > 0.90 && s.pelvisUpY > 0.88 && s.bodyY > 1.30 && s.pelvisY > 0.82 && !s.recovering;
  }, null, { timeout: 15000 }).catch(async error => {
    const state = await page.evaluate(() => window.__FUZZY_QA__.state());
    throw new Error(error.message + ' Recovery state: ' + JSON.stringify(state));
  });

  const forcedBotId = await page.evaluate(() => window.__FUZZY_QA__.forceBotDown());
  await page.waitForFunction((id) => {
    const bot = window.__FUZZY_QA__?.state().bots.find(b => b.id === id);
    return !!bot && bot.alive && bot.recovering === false && bot.upY > 0.78 && bot.pelvisUpY > 0.78 && bot.bodyY > 1.04 && bot.pelvisY > 0.64;
  }, forcedBotId, { timeout: 45000 }).catch(async error => {
    const state = await page.evaluate(() => window.__FUZZY_QA__.state());
    throw new Error(error.message + ' Forced bot ' + forcedBotId + ' state: ' + JSON.stringify(state.bots.find(b => b.id === forcedBotId)));
  });
  await page.waitForFunction((id) => {
    const s = window.__FUZZY_QA__?.state();
    const bot = s?.bots.find(b => b.id === id);
    return !!s && s.upY > 0.90 && s.pelvisUpY > 0.88 && s.bodyY > 1.30 && s.pelvisY > 0.82 && !s.recovering &&
      !!bot && bot.upY > 0.90 && bot.pelvisUpY > 0.88 && bot.bodyY > 1.30 && bot.pelvisY > 0.82 && !bot.recovering;
  }, forcedBotId, { timeout: 8000 }).catch(async error => {
    const state = await page.evaluate(() => window.__FUZZY_QA__.state());
    throw new Error(error.message + ' Final local state: ' + JSON.stringify({alive:state.alive,remote:state.remote,started:state.started,simTime:state.simTime,bodyY:state.bodyY,pelvisY:state.pelvisY,upY:state.upY,pelvisUpY:state.pelvisUpY,recovering:state.recovering,recoveryActive:state.recoveryActive,uprightStableTime:state.uprightStableTime,ragdollTimer:state.ragdollTimer}) + ' Bot state: ' + JSON.stringify(state.bots.find(b => b.id === forcedBotId)));
  });

  if (pageErrors.length) throw new Error('Browser runtime errors: ' + pageErrors.join(' | '));
  console.log(JSON.stringify({ result: 'PASS', spawned, recovered: await page.evaluate(() => window.__FUZZY_QA__.state()) }));
} finally {
  await browser.close();
}
