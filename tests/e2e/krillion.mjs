// End-to-end test of the krillion.io support: the lab page test-pages/lab/krillion.html is served
// under the krillion.io host name (Chrome maps it to the local server), with the scripted model.
//
//   node tests/e2e/krillion.mjs           HEADED=1 to watch
//
// 1. "Play krillion.io by itself" on: each prompt is played as it opens, without any shortcut; a
//    rejected guess is followed by the next, a spelling fix is confirmed, and no guess is repeated.
// 2. The setting off: the shortcut only types the best guess and sends nothing.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startMock } from './mock-claude.mjs';

const root = process.cwd();
const EXT = path.join(root, '.dev', 'ext');
const PORT = 47176;
const MOCK = 47177;
const URL_ = `http://krillion.io:${PORT}/`;

const server = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://x').pathname === '/lab.css' ? 'lab.css' : 'krillion.html';
  res.writeHead(200, { 'content-type': name.endsWith('.css') ? 'text/css' : 'text/html' });
  fs.createReadStream(path.join(root, 'test-pages', 'lab', name)).pipe(res);
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
execFileSync(process.execPath, ['build.mjs', '--out', EXT], { stdio: 'inherit' });
const mock = await startMock(MOCK);

const browser = await puppeteer.launch({
  headless: !process.env.HEADED,
  defaultViewport: { width: 1000, height: 700 },
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--host-resolver-rules=MAP krillion.io 127.0.0.1', '--no-first-run'],
});
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const until = async (page, fn, ms) => {
  try {
    await page.waitForFunction(fn, { timeout: ms, polling: 100 });
    return true;
  } catch {
    return false;
  }
};

try {
  const target = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'), { timeout: 20000 });
  const worker = await target.worker();
  const settings = (auto) => worker.evaluate((s) => chrome.storage.local.set({ settings: s }), {
    apiKey: 'test-key',
    baseUrl: `http://127.0.0.1:${MOCK}`,
    webSearch: false,
    indicator: 'minimal',
    autoKrillion: auto,
  });

  // ---- 1. playing by itself ----
  await settings(true);
  await new Promise((r) => setTimeout(r, 500)); // the watcher is registered on the settings change
  let page = await browser.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await page.bringToFront();
  await page.click('#go');
  const one = await until(page, () => document.body.dataset.landed1, 15000);
  const d1 = await page.evaluate(() => ({ ...document.body.dataset }));
  check('prompt 1 played by itself', one && d1.landed1 === 'Oolong', `sent ${d1.sent1}`);
  check('rejection followed at once, correction confirmed', d1.sent1 === 'Kuding|Olong|Oolong');
  if (!one) {
    console.log('  url', page.url(), 'phase', await page.evaluate(() => document.querySelector('.ds-root').dataset.phase));
    console.log('  scripts', JSON.stringify(await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts())));
    console.log('  model calls', mock.log.length, JSON.stringify(mock.log.at(-1)?.reply ?? null));
    throw new Error('prompt 1 was not played');
  }

  await page.click('#go'); // DESCEND stays with the user
  const two = await until(page, () => document.body.dataset.landed2, 15000);
  const d2 = await page.evaluate(() => ({ ...document.body.dataset }));
  check('prompt 2 played by itself', two && d2.landed2 === 'Stinking Bishop', `sent ${d2.sent2}`);
  const tried = mock.log.filter((l) => /^Prompt: /m.test(l.text)).length;
  check('one model call per prompt', tried === 2, `${tried} calls`);
  await page.close();

  // ---- 2. setting off: type only ----
  await settings(false);
  // Same prompts again: the memory of round 1 would (rightly) say it already landed.
  await worker.evaluate(() => chrome.storage.session.clear());
  await new Promise((r) => setTimeout(r, 500));
  page = await browser.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await page.bringToFront();
  await page.click('#go');
  await new Promise((r) => setTimeout(r, 2500));
  const auto = await page.evaluate(() => document.body.dataset.sent1 ?? '');
  check('nothing sent by itself with the setting off', auto === '');
  const status = await worker.evaluate(async (u) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === u);
    return self.__fpTest.run('one', tab.id);
  }, URL_);
  const typed = await page.$eval('input[aria-label="Your answer"]', (e) => e.value);
  const sent = await page.evaluate(() => document.body.dataset.sent1 ?? '');
  check('shortcut types the best guess only', typed === 'Kuding' && sent === '', `${status?.state}: ${status?.text}`);
} finally {
  await browser.close();
  server.close();
  mock.close();
}
const failed = checks.filter((c) => !c).length;
console.log(`\n${checks.length - failed} of ${checks.length} passed`);
process.exit(failed ? 1 : 0);
