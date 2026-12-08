// Shortcut controller and orchestrator. Modes:
//   one   - answer one question (structured fast path; the general mode takes over when that fails)
//   page  - answer every unanswered question on the open page
//   form  - answer every page, pressing "next" between pages
//   agent - general mode: work on whatever is on screen (drag, match, sort, custom widgets)
//   auto  - the run mode chosen in the popup (Start / Alt+Shift+Q):
//             Manual             one pass of the general mode
//             Auto Fill          everything, page after page, never submitting
//             Auto Fill & Submit answer, submit, check the result and go on to the end (autopilot.ts)
// Only Auto Fill & Submit ever submits. Automatic runs can be paused, resumed and stopped from the
// popup or the on-page indicator. Nothing runs between activations.

import { createProvider } from '../ai';
import { apiInfo } from '../shared/apis';
import type { PlanInput } from '../ai/agent-prompt';
import { ProviderError, type ImageInput, type Provider } from '../ai/provider';
import type { Look, PageApi } from '../content/index';
import type { ActResult, Action, Plan } from '../shared/agent';
import { loadSettings, saveSettings } from '../shared/settings';
import type { Answer, ApplyResult, DetectResult, IndicatorMode, Question, Settings, StatusState } from '../shared/types';
import type { Tried } from '../ai/guess-prompt';
import { agentSummary, runAgent, type AgentReport } from './agent';
import { DEFAULT_PILOT, pilotSummary, runPilot } from './autopilot';
import { playParty, type PartyIo } from './party';
import type { PartyOutcome, PartyState } from '../content/party';
import type { PageState } from '../content/state';
import type { Tried as TriedGuess } from '../ai/guess-prompt';
import { playQuickBox, type QbIo } from './quickbox';
import type { QbOutcome, QbState } from '../content/quickbox';
import type { KrState } from '../content/krillion';
import { playKrillion, type KrIo } from './krillion';
import { releaseDebugger, trustedInput } from './cdp';
import { fetchImage, screenshot, viewportShot } from './images';
import { FatalError, fillForm, fillPage, summary, type PageDriver, type RunReport } from './runner';

type Mode = 'one' | 'page' | 'form' | 'agent' | 'auto';
type Status = (state: StatusState, text?: string, force?: boolean) => void;
const COMMANDS: Record<string, Mode> = { answer: 'one', 'answer-page': 'page', 'answer-form': 'form', 'answer-agent': 'auto' };
const MODES = new Set<Mode>(['one', 'page', 'form', 'agent', 'auto']);

const provider: Provider = createProvider();

// ---- single-flight guard -----------------------------------------------------------------------------
// One run at a time. A shortcut pressed during a run asks that run to stop (a single structured
// answer is too short to stop and simply finishes).
let busy: Mode | null = null;
let cancel = false;
/** Automatic runs only: held at the next safe point (between actions, between turns). */
let paused = false;
let runTab: number | null = null;
/** Re-draws the indicator after a pause or resume (set by the running run). */
let redraw: (() => void) | null = null;

/** Waits while the run is paused. */
async function gate(): Promise<void> {
  // A worker with no extension activity is shut down after about 30 s, which would end a paused
  // run without a trace. Any extension call counts as activity.
  for (let i = 0; paused && !cancel; i++) {
    if (i % 50 === 0) await chrome.storage.session.get('run').catch(() => {});
    await sleep(200);
  }
}
/** False once the run was stopped; waits while it is paused. */
async function checkpoint(): Promise<boolean> {
  await gate();
  return !cancel;
}
function publish(text = ''): void {
  void chrome.storage.session.set({ run: { active: !!busy, mode: busy, paused, text, tab: runTab } }).catch(() => {});
}
function control(action: string): void {
  if (!busy) return;
  if (action === 'pause') paused = true;
  if (action === 'resume') paused = false;
  if (action === 'stop') {
    cancel = true;
    paused = false;
  }
  redraw?.();
  publish();
}
let lastEnd = 0;
let lastStatus: { state: StatusState; text: string } | null = null;

chrome.commands.onCommand.addListener((command) => {
  if (COMMANDS[command]) activate(COMMANDS[command]);
});
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'control') {
    if (msg.action === 'start') sendResponse({ started: !!activate('auto') });
    else {
      control(msg.action);
      sendResponse({ ok: true });
    }
    return;
  }
  if (msg?.type !== 'answer') return;
  const mode: Mode = MODES.has(msg.mode) ? msg.mode : 'one';
  // Auto mode (watch.ts) answers the tab the question appeared in, and reports nothing but answers.
  const auto = !!msg.auto && !!sender.tab?.id;
  sendResponse({ started: !!activate(mode, auto ? { tab: sender.tab, quiet: true } : {}) });
});

/** Starts a run unless one is in flight; returns its completion, or null if it did not start. */
function activate(mode: Mode, target: { tab?: chrome.tabs.Tab; quiet?: boolean } = {}): Promise<void> | null {
  if (busy) {
    if (!target.quiet) cancel = true;
    return null;
  }
  if (!target.quiet && Date.now() - lastEnd < 500) return null;
  busy = mode;
  cancel = false;
  paused = false;
  publish();
  return run(mode, target.tab, !!target.quiet).finally(() => {
    busy = null;
    paused = false;
    redraw = null;
    runTab = null;
    lastEnd = Date.now();
    publish(lastStatus?.text ?? '');
  });
}

// For automated tests (tests/e2e): start a run on a given tab and read its final status. The
// worker's global scope is not reachable from web pages.
(globalThis as Record<string, unknown>).__fpTest = {
  async run(mode: Mode, tabId: number) {
    lastStatus = null;
    lastEnd = 0;
    await activate(mode, { tab: await chrome.tabs.get(tabId) });
    return lastStatus;
  },
  stop() {
    cancel = true;
  },
  control,
  /** Starts a run without waiting for it (to pause/resume/stop it while it runs). */
  start(mode: Mode, tabId: number) {
    lastStatus = null;
    lastEnd = 0;
    void chrome.tabs.get(tabId).then((tab) => activate(mode, { tab }));
  },
  status: () => ({ busy, paused, lastStatus }),
};

// ---- optional page scripts ---------------------------------------------------------------------------
async function syncScript(id: string, on: boolean, matches: string[]): Promise<void> {
  const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [id] })).length > 0;
  if (on && !registered) {
    await chrome.scripting.registerContentScripts([{ id, js: [`${id}.js`], matches, runAt: 'document_idle' }]);
  } else if (!on && registered) {
    await chrome.scripting.unregisterContentScripts({ ids: [id] });
  }
}
/** Optional always-on page scripts: the touch button, and auto mode on one-question-at-a-time sites. */
let syncing: Promise<void> = Promise.resolve();
/** One at a time: an install and a settings change at once would otherwise register stale lists. */
function syncPageScripts(): Promise<void> {
  syncing = syncing.then(syncPageScriptsNow, syncPageScriptsNow);
  return syncing;
}
async function syncPageScriptsNow(): Promise<void> {
  const s = await loadSettings();
  await syncScript('touch', s.touchButton, ['<all_urls>']);
  const watched = s.autoSocrative ? ['*://*.socrative.com/*'] : [];
  // Re-registered when the list changes, so turning one site on or off takes effect at once.
  const now = (await chrome.scripting.getRegisteredContentScripts({ ids: ['watch'] }))[0];
  if (now && JSON.stringify(now.matches) !== JSON.stringify(watched)) await chrome.scripting.unregisterContentScripts({ ids: ['watch'] });
  await syncScript('watch', s.enabled && watched.length > 0, watched);
}
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install' && /Android/i.test(navigator.userAgent)) await saveSettings({ touchButton: true });
  await syncPageScripts();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) void syncPageScripts();
});

// ---- page access -------------------------------------------------------------------------------------
// Functions passed to executeScript are serialized and run in the page's isolated world, so they
// must be self-contained: each one reaches the injected module through globalThis.

interface Frame<T> {
  frameId: number;
  result: T;
}
type G = { __formPilot: PageApi };

async function inFrames<T, A extends unknown[]>(
  tabId: number,
  frameIds: number[] | 'all',
  func: (...args: A) => T | Promise<T>,
  args: A,
): Promise<Frame<T>[]> {
  const target = frameIds === 'all' ? { tabId, allFrames: true } : { tabId, frameIds };
  const res = await chrome.scripting.executeScript({ target, func, args } as any);
  return res.map((r) => ({ frameId: r.frameId, result: r.result as T }));
}

/** Injects the page module on demand (a no-op where it is already present). */
async function inject(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  }
}

function badge(text: string, color = '#5f6368'): void {
  void chrome.action.setBadgeBackgroundColor({ color });
  void chrome.action.setBadgeText({ text });
  if (text && text !== '…') setTimeout(() => void chrome.action.setBadgeText({ text: '' }), 2500);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Ctx {
  settings: Settings;
  tabId: number;
  windowId: number;
  status: Status;
  quiet: boolean;
}

// ---- one activation ----------------------------------------------------------------------------------

async function run(mode: Mode, givenTab: chrome.tabs.Tab | undefined, quiet: boolean): Promise<void> {
  const settings = await loadSettings();
  if (!settings.enabled) return;
  const tab = givenTab ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!tab?.id || !/^(https?|file):/.test(tab.url ?? '')) return quiet ? undefined : badge('!', '#d64545');
  const tabId = tab.id;

  // Automatic runs (Auto Fill, Auto Fill & Submit) show their progress with pause and stop buttons.
  const automatic = mode === 'auto' && settings.runMode !== 'manual';
  runTab = tabId;
  let shown = '';
  const status: Status = (state, text = '', force = false) => {
    if (state !== 'working') lastStatus = { state, text };
    else shown = text || shown;
    badge(state === 'working' ? (paused ? '❚❚' : '…') : state === 'error' ? '!' : '✓', state === 'error' ? '#d64545' : state === 'low' ? '#d9930d' : '#2e9e5b');
    const controls = automatic && state === 'working' ? { paused } : undefined;
    const line = controls && paused ? `Paused - ${shown}` : text;
    if (automatic) publish(line);
    inFrames(
      tabId,
      [0],
      (s: StatusState, t: string, m: IndicatorMode, f: boolean, c?: { paused: boolean }) => (globalThis as unknown as G).__formPilot.status(s, t, m, f, c),
      [state, line, settings.indicator, force, controls],
    ).catch(() => {});
  };
  if (automatic) redraw = () => status('working', shown);
  const ctx: Ctx = { settings, tabId, windowId: tab.windowId, status, quiet };

  try {
    await inject(tabId);
    const api = apiInfo(settings.api);
    if (!settings.apiKey && !api.custom) return status('error', `No ${api.label} API key set - open the Form Pilot popup`);
    if (!settings.model) return status('error', 'No AI model chosen - open the Form Pilot popup');
    if (mode === 'one') await answerOne(ctx);
    else if (mode === 'agent') await general(ctx);
    else if (mode === 'auto') {
      if (settings.runMode === 'submit') await autoSubmit(ctx);
      else if (settings.runMode === 'fill') await autoFill(ctx);
      else await general(ctx);
    } else await answerMany(mode, ctx);
  } catch (e) {
    status('error', e instanceof Error ? e.message : String(e));
  } finally {
    // Whatever happened, the page goes back to refusing submit controls.
    await inFrames(tabId, 'all', () => (globalThis as unknown as G).__formPilot?.policy({ submit: false }), []).catch(() => {});
  }
}

/**
 * krillion.io daily dive. `send` (Auto Fill & Submit): guesses go out one after another and the
 * whole dive is played to the end; otherwise the best guess is only typed in.
 */
async function krillion(ctx: Ctx, send = false): Promise<boolean> {
  const { settings, tabId, status } = ctx;
  const top = async <T, A extends unknown[]>(func: (...args: A) => T | Promise<T>, args: A): Promise<T> => (await inFrames<T, A>(tabId, [0], func, args))[0]?.result;
  const io: KrIo = {
    state: () => top(() => (globalThis as unknown as G).__formPilot?.krState() ?? null, []),
    type: (g) => top((x: string) => (globalThis as unknown as G).__formPilot.krType(x), [g]),
    send: (g) => top((x: string) => (globalThis as unknown as G).__formPilot.krSend(x), [g]),
    guess: async (prompt, tried, count) => (await withPlain(settings, (plain) => provider.guess({ prompt, tried, count }, settings, { plain }))).guesses,
    recall: async (key) => ((await chrome.storage.session.get(`kr:${key}`))[`kr:${key}`] as Tried[] | undefined) ?? [],
    remember: (key, tried) => chrome.storage.session.set({ [`kr:${key}`]: tried }),
    cancelled: () => cancel,
    progress: (text) => status('working', text),
    sleep: async (ms) => {
      await sleep(ms);
      await gate();
    },
  };
  const first = await io.state();
  if (!first) return false;
  status('working', 'Thinking of rare answers');
  // The dive may not have started yet (BEGIN): Auto Fill & Submit waits for the first prompt.
  if (send && first.phase === 'intro') {
    status('working', 'Waiting for the dive to start (press BEGIN)');
    for (let t = 0; t < 120000 && (await checkpoint()); t += 300) {
      const s = await io.state();
      if (s && (s.phase === 'preview' || s.phase === 'answering')) break;
      await sleep(300);
    }
  }
  let res = await playKrillion(io, send);
  if (res) status(res.state, res.text, true);

  // Auto Fill & Submit: move on after each result and play the next prompt, to the end.
  let played = 1;
  while (send && res && (await checkpoint())) {
    const moved = await top(() => (globalThis as unknown as G).__formPilot.krNext(), []);
    if (moved === 'done') {
      status(res.state, `Dive finished (${played} prompts). Last: ${res.text}`, true);
      break;
    }
    if (moved !== 'next') break;
    // The next prompt's preview starts a moment after DESCEND.
    let s: KrState | null = null;
    for (let t = 0; t < 6000 && !cancel; t += 150) {
      s = await io.state();
      if (s && (s.phase === 'preview' || s.phase === 'answering')) break;
      await sleep(150);
    }
    if (!s || (s.phase !== 'preview' && s.phase !== 'answering')) break;
    played++;
    status('working', `Prompt ${played}: thinking of rare answers`);
    res = await playKrillion(io, true);
    if (res) status(res.state, res.text, true);
  }
  return !!res;
}

async function answerOne(ctx: Ctx): Promise<void> {
  const { settings, tabId, status } = ctx;
  if (await krillion(ctx)) return;
  const found = (
    await inFrames<DetectResult, []>(tabId, 'all', () => (globalThis as unknown as G).__formPilot?.detect() ?? { found: false, score: 0 }, [])
  )
    .filter((f) => f.result?.found)
    .sort((a, b) => b.result.score - a.result.score)[0];

  if (!found) {
    // Nothing the structured detectors recognise: hand the screen to the general mode.
    if (ctx.quiet) return;
    return settings.agent ? general(ctx) : visionOnly(ctx);
  }
  const frameId = found.frameId;
  const q = found.result.question!;

  // Screenshot (if the question needs one) before the indicator appears, so it is not in the picture.
  const images = await collectImages(q, ctx.windowId, frameId === 0);
  status('working');

  const answer = await ask(q, images, settings);
  if (!answer.answerable) {
    await inFrames(tabId, [frameId], () => (globalThis as unknown as G).__formPilot.skip(), []);
    return status('error', 'No answer for this question - skipped');
  }
  const [applied] = await inFrames<ApplyResult, [Answer]>(tabId, [frameId], (a) => (globalThis as unknown as G).__formPilot.apply(a), [answer]);
  if (!applied?.result.ok) {
    // The simple way of filling it in did not take: let the general mode enter the same answer.
    if (settings.agent && !ctx.quiet) return general(ctx, `the answer to "${q.prompt.slice(0, 200)}" is: ${describeAnswer(q, answer)}. Entering it the simple way failed (${applied?.result.message ?? 'unknown reason'}).`);
    return status('error', applied?.result.message ?? 'Could not fill in the answer');
  }

  const rejected = applied.result.rejected;
  const low = answer.confidence === 'low' || !!rejected;
  const text = [applied.result.message, rejected ? `The form says: ${rejected}` : answer.confidence === 'low' ? '(low confidence - check this one)' : '', settings.explain ? answer.explanation : '']
    .filter(Boolean)
    .join('\n');
  status(low ? 'low' : 'ok', text, low || (settings.explain && !!answer.explanation));
}

function describeAnswer(q: Question, a: Answer): string {
  const label = (id: number): string => q.options?.[id - 1]?.label ?? String(id);
  if (a.pairs?.length) return a.pairs.map((p) => `${q.rows?.[p.row - 1]?.label ?? p.row} -> ${label(p.option)}`).join('; ');
  if (a.choices?.length) return a.choices.map(label).join('; ');
  return (a.texts ?? []).join(' | ');
}

/** Fill-page and fill-form modes; the loop itself lives in runner.ts. */
async function answerMany(mode: 'page' | 'form', ctx: Ctx): Promise<void> {
  const { settings, status } = ctx;
  const driver = pageDriver(ctx);
  const report: RunReport = { filled: 0, skipped: 0, failed: 0, pages: 1 };
  status('working');
  const ctl = {
    cancelled: () => cancel,
    progress: (done: number, total: number, page: number) =>
      status('working', mode === 'form' ? `Page ${page}: ${done}/${total}` : `${done}/${total}`),
  };
  const answer = (q: Question, images: ImageInput[]): Promise<Answer> => ask(q, images, settings);
  if (mode === 'page') await fillPage(driver, answer, ctl, report);
  else await fillForm(driver, answer, ctl, report);

  if (!report.filled && !report.skipped && !report.failed) {
    if (cancel) return status('ok', 'Stopped by you');
    // Ordinary questions, all answered already: nothing to do, and no reason to pay for the general mode.
    const total = (await inFrames<number, []>(ctx.tabId, 'all', () => (globalThis as unknown as G).__formPilot?.total() ?? 0, [])).reduce((n, f) => n + (f.result ?? 0), 0);
    if (total) return status('ok', `All ${total} question${total === 1 ? ' is' : 's are'} already answered - nothing to fill. Clear an answer to have it redone.`, true);
    // No ordinary questions on this page: it may be an exercise only the general mode can work.
    return settings.agent ? general(ctx) : status('error', 'No unanswered question found on this page');
  }
  status(report.failed || report.rejected || report.stopped ? 'low' : 'ok', summary(report, cancel), true);
}

/** Structured access to the ordinary questions of the page (all frames), for runner.ts. */
function pageDriver(ctx: Ctx): PageDriver {
  const { tabId, windowId } = ctx;
  return {
    list: async () =>
      (await inFrames<Question[], []>(tabId, 'all', () => (globalThis as unknown as G).__formPilot?.list() ?? [], []))
        .filter((f) => f.result?.length)
        .map((f) => ({ frameId: f.frameId, questions: f.result })),
    images: async (frameId, index, q) => {
      if (!q.needsShot) return collectImages(q, windowId, false);
      const [shown] = await inFrames<Question | null, [number]>(tabId, [frameId], (i) => (globalThis as unknown as G).__formPilot.reveal(i), [index]);
      await sleep(150); // let the scroll land before the screenshot
      return collectImages(shown?.result ?? q, windowId, frameId === 0);
    },
    applyAt: async (frameId, index, answer) =>
      (await inFrames<ApplyResult, [number, Answer]>(tabId, [frameId], (i, a) => (globalThis as unknown as G).__formPilot.applyAt(i, a), [index, answer]))[0]
        .result,
    skipAt: async (frameId, index) => {
      await inFrames(tabId, [frameId], (i: number) => (globalThis as unknown as G).__formPilot.skipAt(i), [index]);
    },
    next: async () => (await inFrames<boolean, []>(tabId, [0], () => (globalThis as unknown as G).__formPilot.next(), []))[0].result,
    signature: async () => (await inFrames<string, []>(tabId, [0], () => (globalThis as unknown as G).__formPilot.signature(), []))[0].result,
    settle: async () => {
      // "Next" may load a new document (Google Forms) or re-render in place; wait for either to finish.
      await sleep(900);
      for (let i = 0; i < 40 && (await chrome.tabs.get(tabId)).status !== 'complete'; i++) await sleep(250);
      await inject(tabId);
      await sleep(300);
    },
  };
}

// ---- general mode ------------------------------------------------------------------------------------

/** Numbers of elements in embedded frames are offset by this much per frame, to keep them apart. */
const FRAME_STEP = 10000;

interface Slot {
  frameId: number;
  base: number;
  rect: { x: number; y: number; w: number; h: number };
}

/**
 * General mode. The screen is described as one outline across the page and every visible embedded
 * frame (exercises are often embedded from another site), each frame's elements numbered apart.
 */
async function general(ctx: Ctx, hint?: string): Promise<void> {
  ctx.status('working');
  const report = await generalRun(ctx, { hint });
  const state: StatusState = report.blocked || report.empty ? 'error' : report.done && report.confidence !== 'low' && !cancel ? 'ok' : 'low';
  ctx.status(state, agentSummary(report, cancel), true);
}

interface EpisodeOpts {
  hint?: string;
  /** Auto Fill & Submit: submit-like controls may be pressed (the episode ends after one). */
  submit?: boolean;
  /** Learned input methods to try first on this site. */
  prefer?: Record<string, string>;
  learn?: (a: Action, r: ActResult) => void;
}

/** One general-mode episode on whatever is on screen; returns its report without showing a status. */
async function generalRun(ctx: Ctx, ep: EpisodeOpts): Promise<AgentReport> {
  const { settings, tabId, windowId, status } = ctx;
  const hint = ep.hint;
  await inFrames(tabId, 'all', (p: { submit: boolean; prefer: Record<string, string> }) => (globalThis as unknown as G).__formPilot?.policy(p), [
    { submit: !!ep.submit, prefer: ep.prefer ?? {} },
  ]).catch(() => {});
  let slots: Slot[] = [];
  /** Global ref -> where it lives. */
  let refs = new Map<number, { frameId: number; local: number }>();
  let scale = 1;
  let lastFrame = 0;
  const look = (frameId: number, opts: Record<string, unknown>) =>
    inFrames<Look | null, [Record<string, unknown>]>(tabId, [frameId], (o) => (globalThis as unknown as G).__formPilot?.look(o) ?? null, [opts]).then((r) => r[0]?.result ?? null);
  const mark = (frameId: number, base: number) => inFrames(tabId, [frameId], (b: number) => (globalThis as unknown as G).__formPilot.mark(b), [base]);
  const route = (x: number, y: number): Slot => {
    // A point inside an embedded frame belongs to that frame (the last one listed wins: frames inside frames).
    const p = { x: x / scale, y: y / scale };
    return [...slots].reverse().find((s) => s.base > 0 && p.x >= s.rect.x && p.y >= s.rect.y && p.x < s.rect.x + s.rect.w && p.y < s.rect.y + s.rect.h) ?? slots[0];
  };

  const report: AgentReport = await runAgent(
    {
      observe: async () => {
        const top = await look(0, {});
        if (!top) throw new Error('This page cannot be read');
        scale = top.scale;
        const vw = top.size.w;
        const vh = top.size.h;
        slots = [{ frameId: 0, base: 0, rect: { x: 0, y: 0, w: vw, h: vh } }];
        refs = new Map();
        const titles = [top.obs.title];
        const parts = [top.obs.outline];
        let count = top.obs.count;
        for (const r of top.obs.outline.matchAll(/^\[(\d+)\]/gm)) refs.set(+r[1], { frameId: 0, local: +r[1] });

        const all = (await inFrames<Look | null, [Record<string, unknown>]>(tabId, 'all', (o) => (globalThis as unknown as G).__formPilot?.look(o) ?? null, [{ scale, offset: null }])).filter(
          (f): f is Frame<Look> => f.frameId !== 0 && !!f.result && f.result.visible,
        );
        // Where each frame sits in the viewport. A frame from another origin cannot see where it is,
        // but the frame around it can; frames inside such frames are found one level at a time.
        const placed = new Map<number, { x: number; y: number }>([[0, { x: 0, y: 0 }]]);
        for (const f of all) if (f.result.offset) placed.set(f.frameId, f.result.offset);
        for (let depth = 0; depth < 4; depth++) {
          const open = all.filter((f) => !placed.has(f.frameId));
          if (!open.length) break;
          const hosts = [...placed.keys()];
          let found = false;
          for (const f of open) {
            const rects = await inFrames<{ x: number; y: number } | null, [string]>(tabId, hosts, (u) => (globalThis as unknown as G).__formPilot?.frameRect(u) ?? null, [f.result.obs.url]).catch(() => []);
            const hit = rects.find((r) => r.result && placed.has(r.frameId));
            if (!hit?.result) continue;
            const host = placed.get(hit.frameId)!;
            placed.set(f.frameId, { x: host.x + hit.result.x, y: host.y + hit.result.y });
            found = true;
          }
          if (!found) break;
        }
        const others = all.filter((f) => f.result.obs.count > 0 && placed.has(f.frameId));
        for (const f of others) {
          let child: Look | null = f.result;
          if (!child.offset) {
            child = await look(f.frameId, { scale, offset: placed.get(f.frameId)! });
            if (!child?.offset) continue;
          }
          const { x, y } = child.offset;
          if (x >= vw || y >= vh || x + child.size.w <= 0 || y + child.size.h <= 0) continue; // scrolled out of view
          const base = FRAME_STEP * slots.length;
          slots.push({ frameId: f.frameId, base, rect: { x, y, w: child.size.w, h: child.size.h } });
          titles.push(child.obs.title);
          count += child.obs.count;
          parts.push(
            `--- embedded frame: ${child.obs.title || child.obs.url} ---\n` +
              child.obs.outline.replace(/^\[(\d+)\]/gm, (_m: string, n: string) => {
                refs.set(base + +n, { frameId: f.frameId, local: +n });
                return `[${base + +n}]`;
              }),
          );
        }
        for (const s of slots) await mark(s.frameId, s.base).catch(() => {});
        return { ...top.obs, title: titles.filter(Boolean).join(' - '), outline: parts.join('\n'), count };
      },
      shot: (obs) => viewportShot(windowId, obs.width, obs.height),
      unmark: async () => {
        for (const s of slots) await inFrames(tabId, [s.frameId], () => (globalThis as unknown as G).__formPilot.unmark(), []).catch(() => {});
      },
      perform: async (a) => {
        const where = a.ref ? refs.get(a.ref) : undefined;
        const target = a.to ? refs.get(a.to) : undefined;
        if (a.ref && !where) return { ok: false, changed: false, method: 'none', detail: `there is no element [${a.ref}]` };
        if (a.to && !target) return { ok: false, changed: false, method: 'none', detail: `there is no element [${a.to}]` };
        const frameId = where?.frameId ?? target?.frameId ?? route(a.x, a.y).frameId;
        if (target && target.frameId !== frameId) return { ok: false, changed: false, method: 'none', detail: 'cannot drag from one embedded frame into another' };
        lastFrame = frameId;
        const local: Action = { ...a, ref: where?.local ?? 0, to: target?.local ?? 0 };
        return (await inFrames<ActResult, [Action, number]>(tabId, [frameId], (action, s) => (globalThis as unknown as G).__formPilot.act(action, s), [local, scale]))[0].result;
      },
      trusted: (t) => trustedInput(tabId, t),
      changed: async () => (await inFrames<boolean, []>(tabId, [lastFrame], () => (globalThis as unknown as G).__formPilot.changed(), []))[0].result,
      finish: async () => {
        await releaseDebugger(tabId);
        for (const s of slots) await inFrames(tabId, [s.frameId], () => (globalThis as unknown as G).__formPilot.unmark(), []).catch(() => {});
      },
    },
    {
      plan: (input, image) => plan(input, image, settings),
      cancelled: () => cancel,
      progress: (text) => status('working', text),
      allowTrusted: settings.trustedInput !== 'off',
      useScreenshots: settings.visionFallback,
      hint,
      submit: !!ep.submit,
      gate,
      learn: ep.learn,
    },
  );
  return report;
}

// ---- automatic runs ------------------------------------------------------------------------------------

type Top = <T, A extends unknown[]>(func: (...args: A) => T | Promise<T>, args: A) => Promise<T>;
const topOf = (tabId: number): Top => async (func, args) => (await inFrames(tabId, [0], func, args))[0]?.result;

/** Auto Fill: everything on the page and the pages after it, never submitting. */
async function autoFill(ctx: Ctx): Promise<void> {
  if (await party(ctx, false)) return;
  if (await krillion(ctx, false)) return;
  await answerMany('form', ctx);
}

/** Auto Fill & Submit: answer, submit, check, go on - to the end of the activity. */
async function autoSubmit(ctx: Ctx): Promise<void> {
  if (await party(ctx, true)) return;
  if (await krillion(ctx, true)) return;
  // An answer-box game first; when the page turns into something else (a results screen, an
  // ordinary exercise), the general autopilot takes over from there.
  if ((await quickBox(ctx, true)) && (cancel || lastStatus?.state === 'error')) return;
  if (cancel) return;
  await pilot(ctx);
}

/** krillion.io Puffer Party: plays this player's turns. */
async function party(ctx: Ctx, send: boolean): Promise<boolean> {
  const { settings, tabId, status } = ctx;
  const top = topOf(tabId);
  const first = await top(() => (globalThis as unknown as G).__formPilot?.partyState() ?? null, []);
  if (!first) return false;
  const io: PartyIo = {
    state: () => top(() => (globalThis as unknown as G).__formPilot?.partyState() ?? null, []),
    wait: (ms) => top((m: number) => (globalThis as unknown as G).__formPilot?.partyWait(m) ?? null, [ms]) as Promise<PartyState | null>,
    send: (a) => top((x: string) => (globalThis as unknown as G).__formPilot.partySend(x), [a]) as Promise<PartyOutcome>,
    guess: async (prompt, tried, count) => (await withPlain(settings, (plain) => provider.guess({ prompt, tried, count, style: 'any' }, settings, { plain }))).guesses,
    checkpoint,
    progress: (text) => status('working', text),
    sleep,
  };
  status('working', 'Puffer Party: watching for your turn');
  const res = await playParty(io, send);
  status(res.state, res.text, true);
  return true;
}

/**
 * Any page built like a word game: a prompt, one answer box and a send control, where answers are
 * accepted or rejected with a message (quickbox.ts). Used before the general mode because it is far
 * faster on a clock: one request gives a ranked list of answers.
 */
async function quickBox(ctx: Ctx, send: boolean): Promise<boolean> {
  const { settings, tabId, status } = ctx;
  const top = topOf(tabId);
  const first = await top(() => (globalThis as unknown as G).__formPilot?.qbState() ?? null, []);
  if (!first) return false;
  const io: QbIo = {
    state: () => top(() => (globalThis as unknown as G).__formPilot?.qbState() ?? null, []) as Promise<QbState | null>,
    type: (a) => top((x: string) => (globalThis as unknown as G).__formPilot.qbType(x), [a]) as Promise<boolean>,
    send: (a) => top((x: string) => (globalThis as unknown as G).__formPilot.qbSend(x), [a]) as Promise<QbOutcome>,
    guess: async (prompt: string, tried: TriedGuess[], count: number) =>
      (await withPlain(settings, (plain) => provider.guess({ prompt, tried, count, style: 'any' }, settings, { plain }))).guesses,
    checkpoint,
    progress: (text) => status('working', text),
    sleep,
  };
  status('working', 'Reading the prompt');
  const res = await playQuickBox(io, send);
  if (!res) return false;
  status(res.state, res.text, true);
  return true;
}

interface Learned {
  notes: string[];
  prefer: Record<string, string>;
}
const learnKey = (url: string): string => {
  try {
    return `learn:${new URL(url).hostname}`;
  } catch {
    return 'learn:?';
  }
};

/** The general autopilot for everything else. */
async function pilot(ctx: Ctx): Promise<void> {
  const { settings, tabId, windowId, status } = ctx;
  const url = (await chrome.tabs.get(tabId)).url ?? '';
  const key = learnKey(url);
  const learned: Learned = ((await chrome.storage.local.get(key))[key] as Learned | undefined) ?? { notes: [], prefer: {} };
  const save = (): Promise<void> => chrome.storage.local.set({ [key]: learned });

  const read = async (): Promise<PageState> => {
    const frames = await inFrames<PageState | null, []>(tabId, 'all', () => (globalThis as unknown as G).__formPilot?.pageState() ?? null, []).catch(() => []);
    const states = frames.map((f) => f.result).filter((x): x is PageState => !!x);
    const top = frames.find((f) => f.frameId === 0)?.result ?? states[0];
    if (!top) throw new Error('This page cannot be read');
    // Frames (embedded exercises) count too: busy anywhere is busy, feedback anywhere is feedback.
    const fb = states.find((x) => x.feedback);
    return {
      ...top,
      key: states.map((x) => x.key).join('&'),
      busy: states.some((x) => x.busy),
      feedback: fb?.feedback ?? null,
      feedbackText: fb?.feedbackText ?? '',
      invalid: states.flatMap((x) => x.invalid),
      network: states.find((x) => x.network)?.network ?? '',
      completed: states.some((x) => x.completed),
      completedText: states.find((x) => x.completed)?.completedText ?? '',
      open: states.reduce((n, x) => n + x.open, 0),
    };
  };

  const report = await runPilot(
    {
      read,
      fastFill: async () => {
        const r: RunReport = { filled: 0, skipped: 0, failed: 0, pages: 1 };
        await fillPage(pageDriver(ctx), (q, images) => ask(q, images, settings), { cancelled: () => cancel, progress: (d, t) => status('working', `Filling ${d}/${t}`) }, r);
        return r.filled;
      },
      episode: (hint, submit) =>
        generalRun(ctx, {
          hint,
          submit,
          prefer: learned.prefer,
          learn: (a, r) => {
            // Remember methods that are not each ladder's first choice: they save time next visit.
            if (['touch', 'direct click', 'pointer drag', 'touch drag'].includes(r.method) && learned.prefer[a.do] !== r.method) {
              learned.prefer[a.do] = r.method;
              void save();
            }
          },
        }),
      settle: async (maxMs) => {
        await sleep(500);
        let last: PageState | null = null;
        for (let t = 0; t < maxMs; t += 300) {
          if (!(await chrome.tabs.get(tabId).catch(() => null))) throw new Error('The tab was closed');
          if ((await chrome.tabs.get(tabId)).status !== 'complete') {
            await sleep(300);
            continue;
          }
          await inject(tabId).catch(() => {});
          const now = await read().catch(() => null);
          if (now && !now.busy && last && now.key === last.key && !last.busy) return now;
          last = now ?? last;
          await sleep(300);
        }
        return last ?? read();
      },
      origin: async () => {
        try {
          return new URL((await chrome.tabs.get(tabId)).url ?? '').origin;
        } catch {
          return '';
        }
      },
      checkpoint,
      progress: (text) => status('working', text),
      sleep,
      recall: async () => learned.notes,
      remember: async (note) => {
        if (learned.notes.includes(note)) return;
        learned.notes = [...learned.notes, note].slice(-8);
        await save();
      },
    },
    { ...DEFAULT_PILOT, retries: Math.max(0, Math.min(10, settings.retries)) },
  );
  void windowId;
  const state: StatusState = report.finished ? (report.incorrect ? 'low' : 'ok') : report.stopped ? 'low' : 'error';
  status(state, pilotSummary(report), true);
}

// ---- AI ----------------------------------------------------------------------------------------------

async function collectImages(q: Question, windowId: number, topFrame: boolean): Promise<ImageInput[]> {
  const fetched = await Promise.all((q.images ?? []).map(fetchImage));
  const images = fetched.filter((i): i is ImageInput => !!i);
  if (q.needsShot || images.length < fetched.length) {
    const shot = await screenshot(windowId, 'Screenshot of the question:', topFrame ? q.rect : undefined, q.dpr);
    if (shot) images.push(shot);
  }
  return images;
}

/** Remembers (for this browser session) that optional API features were rejected, to avoid a wasted call each time. */
async function withPlain<T extends { plain: boolean }>(settings: Settings, call: (plain: boolean) => Promise<T>): Promise<T> {
  const key = `plain:${settings.api}:${settings.model}`;
  const plain = !!(await chrome.storage.session.get(key))[key];
  try {
    const res = await call(plain);
    if (res.plain && !plain) void chrome.storage.session.set({ [key]: true });
    return res;
  } catch (e) {
    // A bad key or model fails identically for every question: end a multi-question run at once.
    if (e instanceof ProviderError && e.fatal) throw new FatalError(e.message);
    throw e;
  }
}

const ask = async (q: Question, images: ImageInput[], settings: Settings): Promise<Answer> =>
  (await withPlain(settings, (plain) => provider.answer(q, images, settings, { plain }))).answer;

const plan = async (input: PlanInput, image: ImageInput | null, settings: Settings): Promise<Plan> =>
  (await withPlain(settings, (plain) => provider.plan(input, image, settings, { plain }))).plan;

/** General mode switched off and no form controls found: read the question from a screenshot and show the answer. */
async function visionOnly(ctx: Ctx): Promise<void> {
  const { settings, status } = ctx;
  if (!settings.visionFallback) return status('error', 'No unanswered question found on this page');
  const shot = await screenshot(ctx.windowId, 'Screenshot of the page:');
  if (!shot) return status('error', 'No unanswered question found on this page');
  status('working');
  const q: Question = {
    kind: 'text',
    site: 'screenshot',
    prompt:
      'Answer the question currently shown in the screenshot. If it is multiple choice, reply with the exact text of the correct option(s). If no question is visible, set answerable to false.',
  };
  const answer = await ask(q, [shot], settings);
  const text = answer.texts?.filter(Boolean).join('; ');
  if (!answer.answerable || !text) return status('error', 'No unanswered question found on this page');
  status(answer.confidence === 'low' ? 'low' : 'ok', [text, settings.explain ? answer.explanation : ''].filter(Boolean).join('\n'), true);
}
