// Auto Fill & Submit: the supervisor above the general mode. Each screen is one episode (answer
// it, then press its submit control); after every episode the page is read again and what
// happened is classified - moved on, right or wrong feedback, a rejected field, a network error,
// still loading, nothing at all - and the next episode is told, so it does something different
// rather than the same thing again. Kept free of chrome.* so it can be tested with a fake page.
//
// Safeguards: a screen is submitted at most once unless the page itself asks for another try
// (rejected field, wrong answer with a retry, network failure, or the press visibly did nothing);
// a submission still "in flight" after the wait is never repeated (ambiguous: the run stops); the
// same screen seen too often, too many screens, or leaving the site ends the run.

import type { AgentReport } from './agent';
import type { PageState } from '../content/state';

export type Outcome =
  | 'advanced' // a different screen: the submission went through
  | 'correct' // feedback says right (the next screen may follow on its own or need "next")
  | 'incorrect' // feedback says wrong
  | 'invalid' // a field was rejected
  | 'network' // a network or server failure was shown
  | 'loading' // still busy after the wait: whether it went through is unknown
  | 'unchanged' // nothing visible happened
  | 'completed'; // the activity says it is over

export interface PilotIO {
  /** Reads the page (top frame and visible frames merged). */
  read(): Promise<PageState>;
  /** Fills ordinary questions the cheap way (never submits); how many were filled. */
  fastFill(): Promise<number>;
  /** One general-mode episode on the current screen. `submit`: may press a submit control. */
  episode(hint: string, submit: boolean): Promise<AgentReport>;
  /** Waits for the page to finish reacting; returns the settled state (or the last, still busy). */
  settle(maxMs: number): Promise<PageState>;
  /** Origin of the tab (leaving the site ends the run). */
  origin(): Promise<string>;
  /** Resolves when not paused; false when the run was stopped. */
  checkpoint(): Promise<boolean>;
  progress(text: string): void;
  sleep(ms: number): Promise<void>;
  /** Notes learned on this site in earlier runs, for the planner. */
  recall(): Promise<string[]>;
  remember(note: string): Promise<void>;
}

export interface PilotOptions {
  /** Extra attempts per screen after the first (configurable, default 3). */
  retries: number;
  /** Screens before the run gives up (guards against endless activities). */
  maxScreens: number;
  /** How long to wait for a submission's result. */
  settleMs: number;
}

export interface PilotReport {
  screens: number;
  submitted: number;
  correct: number;
  incorrect: number;
  finished: boolean;
  stopped: boolean;
  /** Why the run ended, in words for the user. */
  reason: string;
  /** One line per screen, for the record. */
  log: string[];
}

export const DEFAULT_PILOT: PilotOptions = { retries: 3, maxScreens: 60, settleMs: 12000 };

/** Compares the page before and after a submission. */
export function classify(before: PageState, after: PageState, submitted: boolean): Outcome {
  if (after.completed && !before.completed) return 'completed';
  if (after.network && after.network !== before.network) return 'network';
  if (after.invalid.length && after.invalid.join() !== before.invalid.join()) return 'invalid';
  if (after.feedback && (after.feedback !== before.feedback || after.feedbackText !== before.feedbackText)) return after.feedback;
  if (after.key !== before.key || after.url !== before.url) return 'advanced';
  if (after.busy) return 'loading';
  if (after.completed) return 'completed';
  if (!submitted) return 'unchanged';
  // Same screen, same messages: the press did nothing visible (a lost click, or a page that ignores it).
  return 'unchanged';
}

const DESCRIBE: Record<Outcome, string> = {
  advanced: 'the page moved on to a new screen',
  correct: 'the page said the answer was right',
  incorrect: 'the page said the answer was wrong',
  invalid: 'the page rejected a field',
  network: 'the page showed a network or server error',
  loading: 'the page was still loading',
  unchanged: 'nothing visible happened',
  completed: 'the activity said it is finished',
};

export async function runPilot(io: PilotIO, opts: PilotOptions = DEFAULT_PILOT): Promise<PilotReport> {
  const report: PilotReport = { screens: 0, submitted: 0, correct: 0, incorrect: 0, finished: false, stopped: false, reason: '', log: [] };
  const origin = await io.origin();
  const learned = await io.recall();
  /** Per screen key: submissions so far, and attempts (episodes). */
  const subs = new Map<string, number>();
  const tries = new Map<string, number>();
  /** What the next episode must know: the last outcomes on this screen. */
  let notes: string[] = [];
  /** The last submission's outcome on the current screen (null: not submitted yet). */
  let lastOut: Outcome | null = null;
  let lastKey = '';
  let netWaits = 0;
  let quiet = 0;

  const end = (reason: string, finished = false): PilotReport => {
    report.reason = reason;
    report.finished = finished;
    return report;
  };

  for (let round = 0; round < opts.maxScreens * (opts.retries + 1); round++) {
    if (!(await io.checkpoint())) {
      report.stopped = true;
      return end('Stopped by you');
    }
    if ((await io.origin()) !== origin) return end('The page left the site it started on - stopped to be safe');

    let state = await io.settle(opts.settleMs);
    if (state.completed && !state.open) return end(state.completedText || 'Finished', true);
    if (state.network && !(lastOut === 'network' && state.key === lastKey)) {
      // A network failure shown before anything was done: wait and look again, a few times.
      // (One that followed a submission here is handled by submitting again, below.)
      if (++netWaits > opts.retries) return end(`The page keeps showing an error: ${state.network}`);
      io.progress(`Network problem on the page - waiting (${netWaits}/${opts.retries})`);
      await io.sleep(1500 * netWaits);
      continue;
    }

    if (state.key !== lastKey) {
      report.screens++;
      lastKey = state.key;
      notes = [];
      lastOut = null;
      if (report.screens > opts.maxScreens) return end(`Stopped after ${opts.maxScreens} screens`);
    }
    const key = state.key;
    const attempt = (tries.get(key) ?? 0) + 1;
    tries.set(key, attempt);
    if (attempt > opts.retries + 1) return end(`Could not get past this screen after ${attempt - 1} attempts (${notes.at(-1) ?? 'no reason shown'})`);

    // Another submission on this screen is allowed only when the page asked for one.
    const submittedHere = subs.get(key) ?? 0;
    // (After "right" the page usually needs Next/Continue, which is a submit-like control too.)
    const retryAllowed = submittedHere === 0 || (lastOut !== null && lastOut !== 'loading');
    const mayAct = submittedHere <= opts.retries;

    io.progress(`Screen ${report.screens}${attempt > 1 ? `, attempt ${attempt}` : ''}: reading`);
    const filled = attempt === 1 ? await io.fastFill().catch(() => 0) : 0;
    const hint = [
      learned.length ? `Learned on this site before: ${learned.join(' ')}` : '',
      filled ? `Form Pilot already entered answers for ${filled} question(s) on this screen (see their values in the outline). If they are right and nothing else is unanswered, go straight to submitting.` : '',
      notes.length ? `On this screen so far: ${notes.join(' ')}` : '',
      submittedHere && !retryAllowed ? 'This screen was already submitted once: do not submit it again; only finish anything still unanswered.' : '',
    ]
      .filter(Boolean)
      .join('\n');
    const before = state;
    const ep = await io.episode(hint, retryAllowed && mayAct);
    if (!(await io.checkpoint())) {
      report.stopped = true;
      return end('Stopped by you');
    }
    if (ep.blocked) return end(ep.note || 'This screen could not be done');

    if (!ep.submitted) {
      state = await io.settle(1500);
      if (state.completed) return end(state.completedText || ep.note || 'Finished', true);
      if (state.key !== key) {
        // The screen moved on by itself (an auto-advancing quiz).
        notes = [];
        continue;
      }
      if (ep.done || ep.empty) {
        // Nothing left to do and nothing to submit: either finished, or a screen that only waits.
        if (++quiet >= 2) return end(ep.note || 'Nothing left to do on this page', !!ep.done);
        await io.sleep(1200);
        continue;
      }
      notes = [`Attempt ${attempt} did not finish (${ep.failed} action(s) had no effect).`];
      continue;
    }

    quiet = 0;
    report.submitted++;
    subs.set(key, submittedHere + 1);
    io.progress(`Screen ${report.screens}: submitted - checking the result`);
    const after = await io.settle(opts.settleMs);
    const out = classify(before, after, true);
    lastOut = out;
    report.log.push(`screen ${report.screens}: ${ep.submitAction} -> ${out}${after.feedbackText ? ` (${after.feedbackText})` : ''}`);

    switch (out) {
      case 'completed':
        return end(after.completedText || 'Finished', true);
      case 'advanced':
        notes = [];
        break;
      case 'correct':
        report.correct++;
        notes = [`The ${DESCRIBE.correct.replace(/^the /, '')} ("${after.feedbackText}"); go on to the next question (press Next/Continue if there is one).`];
        break;
      case 'incorrect':
        report.incorrect++;
        notes = [`After "${ep.submitAction}", ${DESCRIBE.incorrect} ("${after.feedbackText}"). If it allows another try, choose a different answer and submit again; otherwise move on.`];
        break;
      case 'invalid':
        notes = [`After "${ep.submitAction}", the page rejected a field: ${after.invalid.join('; ')}. Fix it and submit again.`];
        break;
      case 'network':
        notes = [`After "${ep.submitAction}", the page showed a network error ("${after.network}"). Waited; submit again if the answers are still there.`];
        await io.sleep(2000);
        break;
      case 'loading':
        // Whether it went through is unknown: pressing again could send it twice.
        return end(`Submitted, but the page was still loading after ${Math.round(opts.settleMs / 1000)} s - stopped so it is not sent twice. Check the page.`);
      case 'unchanged':
        notes = [`After "${ep.submitAction}", nothing visible happened - the press may not have registered. Check the answers are entered, then try another way to submit (another control, or the key Enter in the last field).`];
        break;
    }
  }
  return end('Stopped: too many rounds');
}

export function pilotSummary(r: PilotReport): string {
  const parts = [r.reason];
  if (r.submitted) parts.push(`${r.screens} screen${r.screens === 1 ? '' : 's'}, ${r.submitted} submitted`);
  if (r.correct || r.incorrect) parts.push(`${r.correct} right, ${r.incorrect} wrong`);
  return parts.filter(Boolean).join(' - ');
}
