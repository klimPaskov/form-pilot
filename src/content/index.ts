// Content entry point. Injected on demand when a shortcut is pressed (nothing runs on pages
// otherwise) and exposes a tiny API that the background worker calls via chrome.scripting.

import type { ActResult, Action, Observation } from '../shared/agent';
import type { Answer, ApplyResult, DetectResult, IndicatorMode, Question, StatusState } from '../shared/types';
import { changedSinceLastAction, perform, setPrefer } from './act';
import { pickAdapter } from './adapters';
import { applyAnswer } from './apply';
import { detectAll, detectCurrent, isAnswered, markHandled } from './detect';
import { inView } from './dom';
import { click } from './fill';
import { setIndicatorHidden, showStatus } from './indicator';
import { isKrillion, krNext, krSend, krState, krType, type KrOutcome, type KrState } from './krillion';
import { findNext } from './next';
import { isParty, partySend, partyState, partyWait, type PartyOutcome, type PartyState } from './party';
import { deepQuery, frameOffset, hideMarks, observe, setFrameOffset, setSubmitAllowed, showMarks } from './snapshot';
import { qbSend, qbState, qbType, type QbOutcome, type QbState } from './quickbox';
import { pageState, type PageState } from './state';
import type { Detected } from './types';

let current: Detected | null = null;
/** Questions handed out by list(), addressed by index in applyAt/skipAt/reveal. */
let listed: Detected[] = [];

function describe(d: Detected): Question {
  const r = d.block.getBoundingClientRect();
  return { ...d.question, rect: { x: r.x, y: r.y, w: r.width, h: r.height }, dpr: window.devicePixelRatio };
}
const gone: ApplyResult = { ok: false, message: 'The question is no longer on the page' };

/** Screenshots sent to the planner are at most this wide; coordinates are scaled to match. */
const MAX_SHOT_WIDTH = 1400;

export interface Look {
  obs: Observation;
  scale: number;
  /** Where this frame sits in the tab, or null when that cannot be known from inside. */
  offset: { x: number; y: number } | null;
  size: { w: number; h: number };
  visible: boolean;
}

const api = {
  // ---- structured fast path ----
  /** Finds the one question to answer and returns it as plain data. */
  detect(): DetectResult {
    const hit = detectCurrent();
    current = hit?.d ?? null;
    if (!hit) return { found: false, score: 0 };
    if (!inView(hit.d.block)) hit.d.block.scrollIntoView?.({ block: 'center' });
    return { found: true, score: hit.score, question: describe(hit.d) };
  },
  async apply(answer: Answer): Promise<ApplyResult> {
    if (!current) return gone;
    const d = current;
    current = null;
    return applyAnswer(d, answer);
  },
  /** The model could not answer: remember that, so the next activation moves to the next question. */
  skip(): void {
    if (current) markHandled(current);
    current = null;
  },

  /** Every unanswered question on the page, in order (for the fill-page and fill-form modes). */
  list(): Question[] {
    listed = detectAll().filter((d) => !isAnswered(d));
    return listed.map((d) => d.question);
  },
  /** How many ordinary questions the page has, answered ones included. */
  total(): number {
    return detectAll().length;
  },
  /** Scrolls a listed question into view and returns it with its on-screen rectangle (for screenshots). */
  reveal(index: number): Question | null {
    const d = listed[index];
    if (!d?.block.isConnected) return null;
    d.block.scrollIntoView?.({ block: 'center' });
    return describe(d);
  },
  async applyAt(index: number, answer: Answer): Promise<ApplyResult> {
    const d = listed[index];
    if (!d?.block.isConnected || isAnswered(d)) return gone;
    return applyAnswer(d, answer);
  },
  skipAt(index: number): void {
    if (listed[index]) markHandled(listed[index]);
  },
  /** Clicks the next-page control if there is one. Never clicks a submit control. */
  next(): boolean {
    const el = findNext(document, pickAdapter());
    if (el) click(el);
    return !!el;
  },
  /** Changes whenever the page shows different questions; used to tell whether "next" advanced. */
  signature(): string {
    return `${location.href}|${detectAll().map((d) => d.question.prompt.slice(0, 50)).join('|')}`;
  },

  // ---- general mode ----
  /** Describes what is on screen as an outline of text and numbered elements. */
  look(opts: { scale?: number; offset?: { x: number; y: number } | null } = {}): Look {
    // An offset given by the background (where the page around a cross-origin frame shows it); null
    // forgets an earlier one, since the frame may have moved with scrolling.
    if ('offset' in opts) setFrameOffset(opts.offset ?? null);
    const scale = opts.scale ?? Math.min(1, MAX_SHOT_WIDTH / Math.max(1, window.innerWidth));
    const off = frameOffset();
    return {
      obs: observe(scale),
      scale,
      offset: window.top === window ? { x: 0, y: 0 } : off,
      size: { w: window.innerWidth, h: window.innerHeight },
      visible: document.visibilityState === 'visible' && window.innerWidth > 20 && window.innerHeight > 20,
    };
  },
  /** Where an embedded frame showing `url` sits in this frame's viewport (asked of the frame around it). */
  // ---- krillion.io ----
  krState(): KrState | null {
    return isKrillion() ? krState() : null;
  },
  krType(guess: string): Promise<boolean> {
    return krType(guess);
  },
  krSend(guess: string): Promise<KrOutcome> {
    return krSend(guess);
  },
  krNext(): Promise<'next' | 'done' | 'none'> {
    return krNext();
  },
  partyState(): PartyState | null {
    return isParty() ? partyState() : null;
  },
  partyWait(ms: number): Promise<PartyState | null> {
    return isParty() ? partyWait(ms) : Promise.resolve(null);
  },
  partySend(answer: string): Promise<PartyOutcome> {
    return isParty() ? partySend(answer) : Promise.resolve({ kind: 'closed' });
  },

  // ---- answer-box pages (word games, drills) ----
  qbState(): QbState | null {
    return isParty() || isKrillion() ? null : qbState();
  },
  qbType(answer: string): Promise<boolean> {
    return qbType(answer);
  },
  qbSend(answer: string): Promise<QbOutcome> {
    return qbSend(answer);
  },

  // ---- Auto Fill & Submit ----
  /** What the page says about itself: busy, feedback, rejected fields, errors, finished. */
  pageState(): PageState {
    return pageState();
  },
  /** The run's policy: may submit-like controls be pressed, and which input methods to try first. */
  policy(p: { submit: boolean; prefer?: Record<string, string> }): void {
    setSubmitAllowed(!!p.submit);
    setPrefer(p.prefer ?? {});
  },
  frameRect(url: string): { x: number; y: number } | null {
    const want = (() => {
      try {
        const u = new URL(url);
        return u.origin + u.pathname;
      } catch {
        return url;
      }
    })();
    for (const frame of deepQuery<HTMLIFrameElement>(document, 'iframe,frame')) {
      let src = '';
      try {
        const u = new URL(frame.src, location.href);
        src = u.origin + u.pathname;
      } catch {
        continue;
      }
      if (src !== want) continue;
      const r = frame.getBoundingClientRect();
      return { x: r.left + frame.clientLeft, y: r.top + frame.clientTop };
    }
    return null;
  },
  /** Draws the element numbers for the screenshot, `base` added to each. */
  async mark(base = 0): Promise<void> {
    showMarks(base);
    setIndicatorHidden(true);
    // The screenshot is taken right after: let the numbers reach the screen first.
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  },
  unmark(): void {
    hideMarks();
    setIndicatorHidden(false);
  },
  act(action: Action, scale: number): Promise<ActResult> {
    return perform(action, scale);
  },
  changed(): Promise<boolean> {
    return changedSinceLastAction();
  },

  status(state: StatusState, text: string, mode: IndicatorMode, force: boolean, controls?: { paused: boolean }): void {
    showStatus(state, text, mode, force, controls);
  },
};

export type PageApi = typeof api;
const g = globalThis as { __formPilot?: PageApi };
g.__formPilot ??= api; // re-injection keeps the existing instance and its state
