// End-to-end tests of the Android helper on an emulator, against the same lab pages and the same
// scripted planner as the browser tests.
//
//   node tests/e2e/android.mjs                  all cases
//   node tests/e2e/android.mjs --only touch     a subset
//   node tests/e2e/android.mjs --bridge         a model outside the API plays the planner (.dev/bridge-android)
//
// Needs a running emulator (never a physical phone: only serials starting with "emulator-" are used)
// with Chrome, and the debug build of the helper (cd android && gradle assembleDebug).
// The helper is driven through its debug-only broadcast hook; the page's own verdict is read back
// through Chrome's remote debugging port.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startMock } from './mock-claude.mjs';

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1].split(',') : null;
const bridge = process.argv.includes('--bridge') ? path.join(process.cwd(), '.dev', 'bridge-android') : null;
const root = process.cwd();
const PAGES = 47174;
const MOCK = 47175;
const DEVTOOLS = 47176;
const PKG = 'dev.formpilot.helper';
const HOST = '10.0.2.2'; // the development machine, as seen from the emulator

// `do`: tap = one question, hold = whole page, agent = general mode directly.
const CASES = [
  { page: 'far-question', do: 'tap' },
  { page: 'shadow', do: 'hold' },
  { page: 'editor', do: 'tap' },
  { page: 'trusted', do: 'tap' },
  // Chrome on Android supports page drag-and-drop by touch only in some versions (113: once per page; 124: not at all).
  { page: 'dnd-native', do: 'tap', known: 'Chrome version on this emulator does not support touch drag-and-drop for web pages' },
  { page: 'dnd-pointer', do: 'agent' },
  { page: 'sortable', do: 'agent' },
  { page: 'match-click', do: 'tap' },
  { page: 'date-time', do: 'hold' }, // Chrome's date and time pickers (native dialogs)
  { page: 'date-time', do: 'agent' },
  { page: 'validation', do: 'tap', logs: /flagged: The form says/ }, // the page rejects the planted answer
  { page: 'custom-widgets', do: 'agent' },
  { page: 'canvas', do: 'agent' },
  { page: 'multistep', do: 'agent' },
  { page: 'touch', do: 'agent' },
  { page: 'guard', do: 'agent' },
  // Its dots have no text (only a planner that can see can find them), and it listens to the mouse only:
  // Chrome on Android never turns a finger drag into mouse events, so it cannot be done by touch at all.
  { page: 'connect', do: 'agent', bridgeOnly: true, known: 'the page reacts to a mouse only, which a touch screen cannot produce' },
].filter((c) => (!only || only.includes(c.page)) && (bridge || !c.bridgeOnly));

const serial = execFileSync('adb', ['devices']).toString().split('\n').map((l) => l.split('\t')[0]).find((s) => s.startsWith('emulator-'));
if (!serial) {
  console.error('No emulator is running.');
  process.exit(2);
}
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } }).toString();
const shell = (cmd) => adb('shell', cmd);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hook = (extras) => shell(`am broadcast -a ${PKG}.DUMP -p ${PKG} ${extras}`);
const readLog = () => {
  try {
    return shell(`run-as ${PKG} cat files/log.txt 2>/dev/null`);
  } catch {
    return '';
  }
};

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

// ---- one-time setup ----------------------------------------------------------------------------------
for (let i = 0; i < 90 && !shell('getprop sys.boot_completed').includes('1'); i++) await sleep(2000);
adb('install', '-r', path.join(root, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'));
// Android 13+ blocks accessibility for sideloaded apps until "restricted settings" are allowed (test device only).
try {
  shell(`appops set ${PKG} ACCESS_RESTRICTED_SETTINGS allow`);
} catch {
  /* older Android */
}
shell(`settings put secure enabled_accessibility_services ${PKG}/${PKG}.PilotService`);
shell('settings put secure accessibility_enabled 1');
shell(`echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line`);
shell('am set-debug-app --persistent com.android.chrome');
try {
  shell('pm grant com.android.chrome android.permission.POST_NOTIFICATIONS'); // otherwise Chrome covers the page with a prompt
} catch {
  /* older images have no such permission */
}
shell('settings put system screen_off_timeout 1800000');
shell('input keyevent KEYCODE_WAKEUP');
await sleep(3000);
for (let i = 0; i < 20 && !shell('dumpsys accessibility').includes(`${PKG}/`); i++) await sleep(1000);
if (!shell('dumpsys accessibility').includes(`${PKG}/`)) {
  console.error('The accessibility service of the helper is not running on the emulator.');
  process.exit(2);
}
hook(`--es baseUrl http://${HOST}:${MOCK} --es apiKey test-key`);
adb('forward', `tcp:${DEVTOOLS}`, 'localabstract:chrome_devtools_remote');

const pages = await serveStatic(PAGES);
const mock = await startMock(MOCK, bridge);
const results = [];

/** Asks the page, through Chrome's remote debugging port, what it thinks of its own state. */
async function verdict(url) {
  const targets = await (await fetch(`http://127.0.0.1:${DEVTOOLS}/json`)).json();
  const target = targets.find((t) => t.type === 'page' && t.url === url);
  if (!target) return { error: `page not found in Chrome (${targets.map((t) => t.url).join(', ').slice(0, 120)})` };
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ error: 'no reply from Chrome' }), 8000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'JSON.stringify({...document.body.dataset})', returnByValue: true } }));
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      resolve(JSON.parse(msg.result?.result?.value ?? '{"error":"no value"}'));
    };
    ws.onerror = () => resolve({ error: 'could not reach Chrome' });
  });
}

try {
  for (const c of CASES) {
    const url = `http://${HOST}:${PAGES}/test-pages/lab/${c.page}.html`;
    shell(`am start -a android.intent.action.VIEW -d '${url}' com.android.chrome`);
    await sleep(5000);
    shell(`run-as ${PKG} rm -f files/log.txt`);
    const from = mock.log.length;
    const started = Date.now();
    hook(`--es do ${c.do}`);
    let log = '';
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      log = readLog();
      if (/^DONE/m.test(log)) break;
    }
    await sleep(500);
    let data;
    try {
      data = await verdict(url);
    } catch (e) {
      data = { error: String(e.message).slice(0, 100) };
    }
    const ok = data.solved === 'true' && data.submitted !== 'true' && (!c.logs || bridge || c.logs.test(log));
    if (!ok && c.known) {
      results.push({ ...c, ok: true, knownFail: true, data, log });
      console.log(`KNOWN ${c.page.padEnd(15)} ${c.do.padEnd(6)} ${c.known}`);
      continue;
    }
    results.push({ ...c, ok, secs: ((Date.now() - started) / 1000).toFixed(1), data, log, calls: mock.log.length - from });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.page.padEnd(15)} ${c.do.padEnd(6)} ${String(results.at(-1).secs).padStart(5)}s  ${ok ? '' : JSON.stringify(data)}`);
    if (!ok || process.env.DEBUG) console.log(log.split('\n').map((l) => `      ${l.slice(0, 260)}`).join('\n'));
  }
} finally {
  pages.close();
  mock.close();
}
fs.mkdirSync('.dev', { recursive: true });
fs.writeFileSync(`.dev/e2e-android${bridge ? '-bridge' : ''}.json`, JSON.stringify(results, null, 1));
const failed = results.filter((r) => !r.ok);
const known = results.filter((r) => r.knownFail).length;
console.log(`\n${results.length - failed.length - known} of ${results.length - known} passed${known ? ` (+${known} known browser limitation)` : ''} on ${serial}${bridge ? ' (bridged planner)' : ' (scripted planner)'}`);
process.exit(failed.length ? 1 : 0);
