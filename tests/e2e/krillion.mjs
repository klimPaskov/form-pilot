// End-to-end test of the krillion.io support: the lab page test-pages/lab/krillion.html is served
// under the krillion.io host name (Chrome maps it to the local server), with the scripted model.
//
//   node tests/e2e/krillion.mjs           HEADED=1 to watch
//
// 1. Auto Fill & Submit, started before BEGIN and paused: nothing happens until it is resumed;
//    then the whole dive plays by itself to the end - a rejected guess is followed by the next, a
//    spelling fix is confirmed, a prompt that needs a second batch of guesses, one that runs out
//    of time. No guess is sent twice.
// 2. Stop during a dive: nothing more is sent.
// 3. Auto Fill: the best guess is typed, nothing is sent. The single-question shortcut does the same.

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
  const at = new URL(req.url, 'http://x').pathname;
  const name = at === '/lab.css' ? 'lab.css' : at.startsWith('/party') ? 'party.html' : 'krillion.html';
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
  const settings = (runMode) =>
    worker.evaluate((s) => chrome.storage.local.set({ settings: s }), { apiKey: 'test-key', baseUrl: `http://127.0.0.1:${MOCK}`, webSearch: false, indicator: 'minimal', runMode });
  const tabOf = (u) => worker.evaluate(async (x) => (await chrome.tabs.query({})).find((t) => t.url === x).id, u);
  const open = async (q = '?t=15') => {
    await worker.evaluate(() => chrome.storage.session.clear());
    const p = await browser.newPage();
    await p.goto(URL_ + q, { waitUntil: 'load' });
    await p.bringToFront();
    return p;
  };

  // ---- 1. Auto Fill & Submit: paused, resumed, the whole dive ----
  await settings('submit');
  let page = await open();
  await worker.evaluate((id) => self.__fpTest.start('auto', id), await tabOf(URL_ + '?t=15'));
  await new Promise((r) => setTimeout(r, 400));
  await worker.evaluate(() => self.__fpTest.control('pause'));
  await page.click('#go');
  await new Promise((r) => setTimeout(r, 3000));
  const held = await page.evaluate(() => document.body.dataset.sent1 ?? '');
  check('paused: nothing is sent', held === '');
  await worker.evaluate(() => self.__fpTest.control('resume'));
  const done = await until(page, () => document.body.dataset.done, 90000);
  const d = await page.evaluate(() => ({ ...document.body.dataset }));
  check('resumed: whole dive played to the end, BEGIN the only press', done, JSON.stringify(d).slice(0, 160));
  check('rejection followed at once, correction confirmed', d.sent1 === 'Kuding|Olong|Oolong', d.sent1);
  check('prompts 1-3 landed', d.landed1 === 'Oolong' && d.landed2 === 'Stinking Bishop' && d.landed3 === 'Hoatzin', `bird: ${d.sent3}`);
  check('prompt 4 ran out of time and the dive went on', d.timeout4 === 'true');
  const all = [d.sent1, d.sent2, d.sent3, d.sent4].join('|').split('|').map((x) => x.toLowerCase());
  check('no guess sent twice', new Set(all).size === all.length);
  for (let t = 0; t < 50 && (await worker.evaluate(() => self.__fpTest.status().busy)); t++) await new Promise((r) => setTimeout(r, 200));
  await page.close();

  // ---- 2. Stop mid-dive ----
  page = await open();
  await worker.evaluate((id) => self.__fpTest.start('auto', id), await tabOf(URL_ + '?t=15'));
  await page.click('#go');
  await until(page, () => document.body.dataset.landed1, 20000);
  await worker.evaluate(() => self.__fpTest.control('stop'));
  await new Promise((r) => setTimeout(r, 6000));
  const after = await page.evaluate(() => ({ ...document.body.dataset }));
  check('stopped: no prompt after the current one is played', !after.sent2, JSON.stringify(after).slice(0, 120));
  for (let t = 0; t < 50 && (await worker.evaluate(() => self.__fpTest.status().busy)); t++) await new Promise((r) => setTimeout(r, 200));
  await page.close();

  // ---- 3. Auto Fill and the shortcut: type only ----
  await settings('fill');
  page = await open('');
  await page.click('#go');
  const status = await worker.evaluate(async (u) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === u);
    return self.__fpTest.run('auto', tab.id);
  }, URL_);
  const typed = await page.$eval('input[aria-label="Your answer"]', (e) => e.value);
  const sent = await page.evaluate(() => document.body.dataset.sent1 ?? '');
  check('Auto Fill types the best guess and sends nothing', typed === 'Kuding' && sent === '', `${status?.state}: ${status?.text}`);
  await page.close();
  await settings('manual');
  page = await open('');
  await page.click('#go');
  await worker.evaluate(async (u) => self.__fpTest.run('one', (await chrome.tabs.query({})).find((t) => t.url === u).id), URL_);
  const typed2 = await page.$eval('input[aria-label="Your answer"]', (e) => e.value);
  check('the single-question shortcut types only', typed2 === 'Kuding' && !(await page.evaluate(() => document.body.dataset.sent1)));

  // ---- 4. Puffer Party ----
  const party = async (query) => {
    await worker.evaluate((s) => chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, ...s } })), { runMode: 'submit' });
    const u = `http://krillion.io:${PORT}/party/ABCD${query}`;
    const p = await browser.newPage();
    await p.goto(u, { waitUntil: 'load' });
    await p.bringToFront();
    await worker.evaluate((id) => self.__fpTest.start('auto', id), await tabOf(u));
    await p.click('#start');
    return p;
  };
  page = await party('?turns=3');
  const over = await until(page, () => document.body.dataset.over, 60000);
  let pd = await page.evaluate(() => ({ ...document.body.dataset }));
  check('Puffer Party: plays every turn to the end of the game', over && pd.passed === '3' && !pd.popped, JSON.stringify(pd));
  check('Puffer Party: never repeats or sends what was already said', pd.repeats === '0' && !/apple|banana/.test(pd.sent), pd.sent);
  await worker.evaluate(() => self.__fpTest.control('stop'));
  for (let t = 0; t < 50 && (await worker.evaluate(() => self.__fpTest.status().busy)); t++) await new Promise((r) => setTimeout(r, 200));
  await page.close();
} finally {
  await browser.close();
  server.close();
  mock.close();
}
const failed = checks.filter((c) => !c).length;
console.log(`\n${checks.length - failed} of ${checks.length} passed`);
process.exit(failed ? 1 : 0);
