import { describe, expect, it } from 'vitest';
import type { AgentReport } from '../src/background/agent';
import { classify, runPilot, type PilotIO } from '../src/background/autopilot';
import type { PageState } from '../src/content/state';

const S = (p: Partial<PageState> = {}): PageState => ({
  url: 'https://x.test/q',
  key: 'q1',
  busy: false,
  feedback: null,
  feedbackText: '',
  invalid: [],
  network: '',
  completed: false,
  completedText: '',
  open: 3,
  ...p,
});

const R = (p: Partial<AgentReport> = {}): AgentReport => ({
  done: true,
  blocked: false,
  empty: false,
  acted: 2,
  failed: 0,
  steps: 1,
  note: '',
  confidence: 'high',
  submitted: true,
  submitAction: 'click [9]',
  history: [],
  ...p,
});

/**
 * A scripted activity. `after[i]` is what the page shows after the i-th submission (states in a
 * row: busy ones first, then the settled one). Episodes that do not submit leave the page as it is.
 */
function fake(script: { start: PageState; after: PageState[][]; episodes?: Partial<AgentReport>[]; origin?: string[] }) {
  let page = script.start;
  let queue: PageState[] = [];
  const hints: string[] = [];
  const submits: boolean[] = [];
  let sub = 0;
  let ep = 0;
  let stopped = false;
  const origins = script.origin ?? [];
  const io: PilotIO = {
    read: async () => page,
    fastFill: async () => 0,
    episode: async (hint, submit) => {
      hints.push(hint);
      submits.push(submit);
      const r = R(script.episodes?.[ep++] ?? {});
      if (!submit) r.submitted = false;
      if (r.submitted) queue = [...(script.after[sub++] ?? [page])];
      return r;
    },
    settle: async () => {
      // Busy states are seen until the wait runs out; the last one is where the page settles.
      while (queue.length) page = queue.shift()!;
      return page;
    },
    origin: async () => origins.shift() ?? 'https://x.test',
    checkpoint: async () => !stopped,
    progress: () => {},
    sleep: async () => {},
    recall: async () => [],
    remember: async () => {},
  };
  return { io, hints, submits, stop: () => (stopped = true), count: () => sub };
}

describe('classify', () => {
  it('tells the outcomes apart', () => {
    const b = S();
    expect(classify(b, S({ key: 'q2' }), true)).toBe('advanced');
    expect(classify(b, S({ feedback: 'incorrect', feedbackText: 'Wrong' }), true)).toBe('incorrect');
    expect(classify(b, S({ feedback: 'correct', feedbackText: 'Correct!' }), true)).toBe('correct');
    expect(classify(b, S({ invalid: ['Must be a number'] }), true)).toBe('invalid');
    expect(classify(b, S({ network: 'Network error' }), true)).toBe('network');
    expect(classify(b, S({ busy: true }), true)).toBe('loading');
    expect(classify(b, S({ completed: true, completedText: 'Quiz complete' }), true)).toBe('completed');
    expect(classify(b, S(), true)).toBe('unchanged');
  });
});

describe('autopilot', () => {
  it('goes screen by screen to the end', async () => {
    const f = fake({ start: S(), after: [[S({ key: 'q2' })], [S({ key: 'q3' })], [S({ key: 'end', completed: true, completedText: 'You scored 3/3', open: 0 })]] });
    const r = await runPilot(f.io);
    expect(r.finished).toBe(true);
    expect(r.reason).toBe('You scored 3/3');
    expect(r.submitted).toBe(3);
  });

  it('retries a press that did not register, telling the planner what happened', async () => {
    const f = fake({ start: S(), after: [[S()], [S({ key: 'end', completed: true, completedText: 'Done! You got 1' })]] });
    const r = await runPilot(f.io);
    expect(r.finished).toBe(true);
    expect(f.count()).toBe(2);
    expect(f.hints[1]).toMatch(/nothing visible happened/);
    expect(f.submits).toEqual([true, true]);
  });

  it('never submits twice while a submission may still be in flight', async () => {
    const f = fake({ start: S(), after: [[S({ busy: true })]] });
    const r = await runPilot(f.io);
    expect(f.count()).toBe(1);
    expect(r.finished).toBe(false);
    expect(r.reason).toMatch(/still loading.*not sent twice/);
  });

  it('after a wrong answer, tries again with the feedback in hand', async () => {
    const f = fake({
      start: S(),
      after: [[S({ feedback: 'incorrect', feedbackText: 'Not quite, try again' })], [S({ key: 'q2' })], [S({ key: 'end', completed: true, completedText: 'Quiz complete', open: 0 })]],
    });
    const r = await runPilot(f.io);
    expect(r.finished).toBe(true);
    expect(r.incorrect).toBe(1);
    expect(f.hints[1]).toMatch(/wrong.*Not quite/);
  });

  it('fixes a rejected field and submits again', async () => {
    const f = fake({ start: S(), after: [[S({ invalid: ['Must be a number'] })], [S({ key: 'thanks', completed: true, completedText: 'Your response has been recorded', open: 0 })]] });
    const r = await runPilot(f.io);
    expect(r.finished).toBe(true);
    expect(f.hints[1]).toMatch(/rejected a field: Must be a number/);
  });

  it('gives up on a screen after the retry limit', async () => {
    const f = fake({ start: S(), after: [[S()], [S()], [S()], [S()], [S()], [S()]] });
    const r = await runPilot(f.io, { retries: 2, maxScreens: 10, settleMs: 100 });
    expect(r.finished).toBe(false);
    expect(f.count()).toBe(3);
    expect(r.reason).toMatch(/Could not get past this screen/);
  });

  it('waits out a network error and submits again', async () => {
    const f = fake({ start: S(), after: [[S({ network: 'Network error - please try again later' })], [S({ key: 'q2', completed: true, completedText: 'All done', open: 0 })]] });
    const r = await runPilot(f.io);
    expect(r.finished).toBe(true);
    expect(f.hints[1]).toMatch(/network error/);
  });

  it('stops when the page leaves the site', async () => {
    const f = fake({ start: S(), after: [[S({ key: 'q2' })]], origin: ['https://x.test', 'https://x.test', 'https://evil.test'] });
    const r = await runPilot(f.io);
    expect(r.reason).toMatch(/left the site/);
  });

  it('stops at once when told to', async () => {
    const f = fake({ start: S(), after: [] });
    f.stop();
    const r = await runPilot(f.io);
    expect(r.stopped).toBe(true);
    expect(f.count()).toBe(0);
  });

  it('ends when the planner finds nothing left and nothing changes', async () => {
    const f = fake({ start: S(), after: [], episodes: [{ submitted: false, done: true, acted: 0 }, { submitted: false, done: true, acted: 0 }] });
    const r = await runPilot(f.io);
    expect(r.reason).toMatch(/Nothing left|nothing/i);
    expect(f.count()).toBe(0);
  });
});
