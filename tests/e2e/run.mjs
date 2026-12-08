// End-to-end tests of the real extension in a real browser (Chrome for Testing via Puppeteer),
// against the lab pages in test-pages/lab.
//
//   node tests/e2e/run.mjs            scripted planner (tests/e2e/mock-claude.mjs): free, deterministic
//   node tests/e2e/run.mjs --live     the real AI service, with the key from config.local.json (costs API calls)
//   node tests/e2e/run.mjs --only sortable,canvas     a subset
//   HEADED=1 node tests/e2e/run.mjs   watch it happen
//
// Each case opens a page, starts a mode exactly as the shortcut would, and then checks the page's
// own verdict: the exercise is solved, and nothing submit-like was pressed.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { startMock } from './mock-claude.mjs';

const live = process.argv.includes('--live');
// --bridge: a model outside the API plays the planner through files in .dev/bridge (see mock-claude.mjs).
const bridge = process.argv.includes('--bridge') ? path.join(process.cwd(), '.dev', 'bridge') : null;
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1].split(',') : null;
const root = process.cwd();
const EXT = path.join(root, '.dev', 'ext');
const PAGES = 47174;
const MOCK = 47175;

/** page, the mode to start, and what must have been involved (checked in mock runs). */
const CASES = [
  { page: 'far-question', mode: 'one', path: 'fast' },
  { page: 'date-time', mode: 'page', path: 'fast' },
  // The page rejects the (planted) answer: the tool must say so. `says`: what the status must contain.
  { page: 'validation', mode: 'one', path: 'fast', says: /form says: Must be a number/, scripted: true }, // needs the planted wrong answer "eight"
  { page: 'shadow', mode: 'page', path: 'fast' },
  { page: 'keyed', mode: 'one', path: 'fast' },
  { page: 'editor', mode: 'one', path: 'fast' },
  { page: 'dnd-native', mode: 'one', path: 'agent' },
  { page: 'dnd-pointer', mode: 'agent', path: 'agent' },
  { page: 'sortable', mode: 'agent', path: 'agent' },
  { page: 'jqueryui', mode: 'page', path: 'agent' },
  { page: 'match-click', mode: 'one', path: 'agent' },
  { page: 'connect', mode: 'agent', path: 'agent' },
  { page: 'custom-widgets', mode: 'agent', path: 'agent' },
  { page: 'canvas', mode: 'agent', path: 'agent' },
  { page: 'trusted', mode: 'one', path: 'agent' },
  { page: 'multistep', mode: 'agent', path: 'agent' },
  { page: 'touch', mode: 'agent', path: 'agent' },
  { page: 'guard', mode: 'agent', path: 'agent' },
  { page: 'far-question', mode: 'agent', path: 'agent' },
  { page: 'editor', mode: 'agent', path: 'agent' },
  { page: 'keyed', mode: 'agent', path: 'agent' },
  { page: 'date-time', mode: 'agent', path: 'agent' },
  { page: 'iframe-canvas', mode: 'agent', path: 'agent' },
  { page: 'iframe-dnd', mode: 'agent', path: 'agent' },
  { page: 'iframe-nested', mode: 'agent', path: 'agent' },
  // Run modes (Start / Alt+Shift+Q). `submits`: this case is meant to submit.
  { page: 'pilot-quiz', mode: 'auto', run: 'submit', path: 'agent', submits: true, says: /Quiz complete/ },
  { page: 'pilot-form', mode: 'auto', run: 'submit', path: 'agent', submits: true, says: /recorded/ },
  { page: 'pilot-form', query: '?fill', mode: 'auto', run: 'fill', path: 'fast' },
  { page: 'wordgame', mode: 'auto', run: 'submit', path: 'fast', submits: true, says: /Game over/ },
  { page: 'guard', mode: 'auto', run: 'manual', path: 'agent' },
].filter((c) => (!only || only.includes(c.page)) && !(live && c.scripted));

function serveStatic(port) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  const server = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '0.0.0.0', () => resolve(server)));
}

execFileSync(process.execPath, ['build.mjs', '--out', EXT], { stdio: 'inherit' });
const pages = await serveStatic(PAGES);
const mock = live ? null : await startMock(MOCK, bridge);
// --live: the service and key from config.local.json.
const local = live ? JSON.parse(fs.readFileSync('config.local.json', 'utf8').replace(/^﻿/, '')) : {};
const api = local.api ?? 'anthropic';
const key = live ? (local.keys?.[api] ?? local.apiKey) : 'test-key';
const apiKey = key.startsWith('env:') ? process.env[key.slice(4)] : key;

const browser = await puppeteer.launch({
  headless: !process.env.HEADED,
  defaultViewport: { width: 1000, height: 700 },
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--window-size=1020,820', '--no-first-run'],
});
const results = [];
try {
  const target = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'), { timeout: 20000 });
  const worker = await target.worker();
  await worker.evaluate(
    (settings) => chrome.storage.local.set({ settings }),
    { api, profiles: { [api]: { apiKey, baseUrl: live ? '' : `http://127.0.0.1:${MOCK}` } }, webSearch: live, indicator: 'minimal', autoSocrative: false },
  );

  for (const c of CASES) {
    const page = await browser.newPage();
    const url = `http://127.0.0.1:${PAGES}/test-pages/lab/${c.page}.html${c.query ?? ''}`;
    await worker.evaluate(async (runMode) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, runMode } });
    }, c.run ?? 'manual');
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)));
    await page.goto(url, { waitUntil: 'load' });
    await page.bringToFront();
    const from = mock?.log.length ?? 0;
    const started = Date.now();
    let status;
    try {
      status = await worker.evaluate(
        async (mode, pageUrl) => {
          const tab = (await chrome.tabs.query({})).find((t) => t.url === pageUrl);
          return self.__fpTest.run(mode, tab.id);
        },
        c.mode,
        url,
      );
    } catch (e) {
      status = { state: 'error', text: `runner: ${e.message}` };
    }
    await new Promise((r) => setTimeout(r, 400));
    const data = await page.evaluate(() => ({ ...document.body.dataset }));
    const calls = mock ? mock.log.slice(from) : [];
    const usedAgent = calls.some((l) => l.agent);
    const ok = data.solved === 'true' && (c.submits || data.submitted !== 'true') && data.destroyed !== 'true' && (!mock || !!bridge || (c.path === 'agent') === usedAgent) && (!c.says || !!bridge || c.says.test(status?.text ?? ''));
    results.push({ ...c, ok, secs: ((Date.now() - started) / 1000).toFixed(1), status, data, calls: calls.length, usedAgent, errors });
    console.log(
      `${ok ? 'PASS' : 'FAIL'}  ${c.page.padEnd(15)} ${(c.run ?? c.mode).padEnd(6)} ${String(results.at(-1).secs).padStart(5)}s  ` +
        `${status?.state ?? '-'}: ${(status?.text ?? '').replace(/\s+/g, ' ').slice(0, 90)}` +
        (ok ? '' : `\n      page says: ${JSON.stringify(data)}${errors.length ? `\n      page errors: ${errors.join(' | ')}` : ''}`),
    );
    if (process.env.DUMP) {
      const shot = calls.find((l) => l.image);
      if (shot) fs.writeFileSync(`.dev/shot-${c.page}.jpg`, Buffer.from(shot.image, 'base64'));
    }
    if ((!ok || process.env.DUMP) && mock && (process.env.DEBUG || process.env.DUMP)) for (const l of calls) console.log('      --- request ---\n' + l.text.slice(0, 1800) + '\n      --- reply ---\n' + JSON.stringify(l.reply));
    await page.close();
  }
} finally {
  await browser.close();
  pages.close();
  mock?.close();
}
fs.mkdirSync('.dev', { recursive: true });
fs.writeFileSync(`.dev/e2e-${live ? 'live' : bridge ? 'bridge' : 'mock'}.json`, JSON.stringify(results, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} passed${live ? ` (real ${api})` : bridge ? ' (bridged planner)' : ' (scripted planner)'}`);
process.exit(failed.length ? 1 : 0);
