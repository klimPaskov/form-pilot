// End-to-end test of the krillion.io support: the lab page test-pages/lab/krillion.html is served
// under the krillion.io host name (Chrome maps it to the local server), with the scripted model.
//
//   node tests/e2e/krillion.mjs           HEADED=1 to watch
//
// 1. "Play by itself" on: a prompt is played as it opens, without any shortcut; a rejected guess is
//    followed by the next, a spelling fix is confirmed; it then stays on the result.
// 2. "Play the whole dive" on as well: after BEGIN everything runs by itself to the end, including a
//    prompt that needs more guesses than the first batch and one that runs out of time. No repeats.
// 3. Both off: the shortcut only types the best guess and sends nothing.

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
  const settings = (auto, whole = false) => worker.evaluate((s) => chrome.storage.local.set({ settings: s }), {
    apiKey: 'test-key',
    baseUrl: `http://127.0.0.1:${MOCK}`,
    webSearch: false,
    indicator: 'minimal',
    autoKrillion: auto,
    krillionWholeDive: whole,
  });

  // ---- 1. playing by itself, one prompt at a time ----
  await settings(true, false);
  await new Promise((r) => setTimeout(r, 500)); // the watcher is registered on the settings change
  let page = await browser.newPage();
  await page.goto(URL_ + '?t=15', { waitUntil: 'load' });
  await page.bringToFront();
  await page.click('#go');
  const one = await until(page, () => document.body.dataset.landed1, 15000);
  const d1 = await page.evaluate(() => ({ ...document.body.dataset }));
  check('prompt 1 played by itself', one && d1.landed1 === 'Oolong', `sent ${d1.sent1}`);
  check('rejection followed at once, correction confirmed', d1.sent1 === 'Kuding|Olong|Oolong');
  if (!one) throw new Error('prompt 1 was not played');
  await new Promise((r) => setTimeout(r, 3500));
  const stayed = await page.evaluate(() => document.querySelector('.ds-root').dataset.phase);
  check('without "whole dive" it stays on the result', stayed === 'feedback');
  await page.close();

  // ---- 2. the whole dive: only BEGIN is pressed ----
  await settings(true, true);
  await worker.evaluate(() => chrome.storage.session.clear());
  await new Promise((r) => setTimeout(r, 500));
  page = await browser.newPage();
  await page.goto(URL_ + '?t=15', { waitUntil: 'load' });
  await page.bringToFront();
  await page.click('#go');
  const done = await until(page, () => document.body.dataset.done, 90000);
  const d = await page.evaluate(() => ({ ...document.body.dataset }));
  check('whole dive played to the end with one press', done, JSON.stringify(d).slice(0, 160));
  check('prompts 1-3 landed', d.landed1 === 'Oolong' && d.landed2 === 'Stinking Bishop' && d.landed3 === 'Hoatzin', `bird: ${d.sent3}`);
  check('prompt 4 ran out of time and the dive went on', d.timeout4 === 'true');
  const all = [d.sent1, d.sent2, d.sent3, d.sent4].join('|').split('|').map((x) => x.toLowerCase());
  check('no guess sent twice', new Set(all).size === all.length);
  await page.close();

  // ---- 3. setting off: type only ----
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
