// Shortcut controller and orchestrator. Four modes, each with its own shortcut:
//   one   - answer one question (structured fast path; the general mode takes over when that fails)
//   page  - answer every unanswered question on the open page
//   form  - answer every page, pressing "next" between pages
//   agent - general mode: work on whatever is on screen (drag, match, sort, custom widgets)
// No mode ever submits a form, and nothing runs between activations.

import { createAnthropicProvider } from '../ai/anthropic';
import type { PlanInput } from '../ai/agent-prompt';
import { ProviderError, type ImageInput, type Provider } from '../ai/provider';
import type { PageApi } from '../content/index';
import type { ActResult, Action, Observation, Plan } from '../shared/agent';
import { loadSettings, saveSettings } from '../shared/settings';
import type { Answer, ApplyResult, DetectResult, IndicatorMode, Question, Settings, StatusState } from '../shared/types';
import { agentSummary, runAgent, type AgentReport } from './agent';
import { releaseDebugger, trustedInput } from './cdp';
import { fetchImage, screenshot, viewportShot } from './images';
import { FatalError, fillForm, fillPage, summary, type PageDriver, type RunReport } from './runner';

type Mode = 'one' | 'page' | 'form' | 'agent';
type Status = (state: StatusState, text?: string, force?: boolean) => void;
const COMMANDS: Record<string, Mode> = { answer: 'one', 'answer-page': 'page', 'answer-form': 'form', 'answer-agent': 'agent' };
const MODES = new Set<Mode>(['one', 'page', 'form', 'agent']);

const provider: Provider = createAnthropicProvider();

// ---- single-flight guard -----------------------------------------------------------------------------
// One run at a time. A shortcut pressed during a run asks that run to stop (a single structured
// answer is too short to stop and simply finishes).
let busy: Mode | null = null;
let cancel = false;
let lastEnd = 0;
let lastStatus: { state: StatusState; text: string } | null = null;

chrome.commands.onCommand.addListener((command) => {
  if (COMMANDS[command]) activate(COMMANDS[command]);
});
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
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
  return run(mode, target.tab, !!target.quiet).finally(() => {
    busy = null;
    lastEnd = Date.now();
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
async function syncPageScripts(): Promise<void> {
  const s = await loadSettings();
  await syncScript('touch', s.touchButton, ['<all_urls>']);
  await syncScript('watch', s.enabled && s.autoSocrative, ['*://*.socrative.com/*']);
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

  const status: Status = (state, text = '', force = false) => {
    if (state !== 'working') lastStatus = { state, text };
    badge(state === 'working' ? '…' : state === 'error' ? '!' : '✓', state === 'error' ? '#d64545' : state === 'low' ? '#d9930d' : '#2e9e5b');
    inFrames(
      tabId,
      [0],
      (s: StatusState, t: string, m: IndicatorMode, f: boolean) => (globalThis as unknown as G).__formPilot.status(s, t, m, f),
      [state, text, settings.indicator, force],
    ).catch(() => {});
  };
  const ctx: Ctx = { settings, tabId, windowId: tab.windowId, status, quiet };

  try {
    await inject(tabId);
    if (!settings.apiKey) return status('error', 'No API key set - open the Form Pilot popup');
    if (mode === 'one') await answerOne(ctx);
    else if (mode === 'agent') await general(ctx);
    else await answerMany(mode, ctx);
  } catch (e) {
    status('error', e instanceof Error ? e.message : String(e));
  }
}

async function answerOne(ctx: Ctx): Promise<void> {
  const { settings, tabId, status } = ctx;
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

  const low = answer.confidence === 'low';
  const text = [applied.result.message, low ? '(low confidence - check this one)' : '', settings.explain ? answer.explanation : '']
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
  const { settings, tabId, windowId, status } = ctx;
  const driver: PageDriver = {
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
    // No ordinary questions on this page: it may be an exercise only the general mode can work.
    return settings.agent && !cancel ? general(ctx) : status('error', 'No unanswered question found on this page');
  }
  status(report.failed || report.stopped ? 'low' : 'ok', summary(report, cancel), true);
}

// ---- general mode ------------------------------------------------------------------------------------

type Look = { obs: Observation; scale: number };

async function general(ctx: Ctx, hint?: string): Promise<void> {
  const { settings, tabId, windowId, status } = ctx;
  let frameId = 0;
  let scale = 1;
  status('working');

  const report: AgentReport = await runAgent(
    {
      observe: async () => {
        const frames = (await inFrames<Look | null, []>(tabId, 'all', () => (globalThis as unknown as G).__formPilot?.look() ?? null, [])).filter(
          (f): f is Frame<Look> => !!f.result,
        );
        // Work in the top frame unless the exercise clearly lives in an embedded one.
        const top = frames.find((f) => f.frameId === 0) ?? frames[0];
        const richest = [...frames].sort((a, b) => b.result.obs.count - a.result.obs.count)[0];
        const chosen = richest && top && richest.result.obs.count > Math.max(2, top.result.obs.count * 2) ? richest : top;
        if (!chosen) throw new Error('This page cannot be read');
        frameId = chosen.frameId;
        scale = chosen.result.scale;
        await inFrames(tabId, [frameId], () => (globalThis as unknown as G).__formPilot.mark(), []);
        return chosen.result.obs;
      },
      shot: (obs) => viewportShot(windowId, obs.width, obs.height),
      unmark: async () => {
        await inFrames(tabId, [frameId], () => (globalThis as unknown as G).__formPilot.unmark(), []).catch(() => {});
      },
      perform: async (a) =>
        (await inFrames<ActResult, [Action, number]>(tabId, [frameId], (action, s) => (globalThis as unknown as G).__formPilot.act(action, s), [a, scale]))[0].result,
      trusted: (t) => trustedInput(tabId, t),
      changed: async () => (await inFrames<boolean, []>(tabId, [frameId], () => (globalThis as unknown as G).__formPilot.changed(), []))[0].result,
      finish: async () => {
        await releaseDebugger(tabId);
        await inFrames(tabId, [frameId], () => (globalThis as unknown as G).__formPilot.unmark(), []).catch(() => {});
      },
    },
    {
      plan: (input, image) => plan(input, image, settings),
      cancelled: () => cancel,
      progress: (text) => status('working', text),
      allowTrusted: settings.trustedInput !== 'off',
      useScreenshots: settings.visionFallback,
      hint,
    },
  );

  const state: StatusState = report.blocked || report.empty ? 'error' : report.done && report.confidence !== 'low' && !cancel ? 'ok' : 'low';
  status(state, agentSummary(report, cancel), true);
}

// ---- Claude ------------------------------------------------------------------------------------------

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
  const key = `plain:${settings.model}`;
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
