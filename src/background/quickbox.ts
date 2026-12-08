// The loop for answer-box pages (content/quickbox.ts): one request gives a ranked list of answers
// for the prompt, sent one after another until one is taken; then it waits for the next prompt
// (or for the box to come back, in turn-based games) and goes on, until the box is gone, the
// page stays idle, or the run is stopped. Never sends the same answer twice for a prompt. Kept free
// of chrome.* for testing.

import type { Tried } from '../ai/guess-prompt';
import { normaliseGuess } from '../ai/guess-prompt';
import type { QbOutcome, QbState } from '../content/quickbox';
import type { StatusState } from '../shared/types';

export interface QbIo {
  state(): Promise<QbState | null>;
  type(answer: string): Promise<boolean>;
  send(answer: string): Promise<QbOutcome>;
  guess(prompt: string, tried: Tried[], count: number): Promise<string[]>;
  checkpoint(): Promise<boolean>;
  progress(text: string): void;
  sleep(ms: number): Promise<void>;
}

export interface QbResult {
  state: StatusState;
  text: string;
}

const FIRST = 8;
const REFILL = 8;
const MAX_SENDS = 120;
const IDLE_MS = 45000;

/** Returns null when the page is not an answer-box page. `send` false: only type the best answer. */
export async function playQuickBox(io: QbIo, send: boolean): Promise<QbResult | null> {
  const start = await io.state();
  if (!start) return null;
  if (!send) {
    const list = await io.guess(start.prompt, [], 5);
    if (!list.length) return { state: 'error', text: 'The AI had no answer for this prompt' };
    const ok = await io.type(list[0]);
    return ok
      ? { state: 'ok', text: `Typed "${list[0]}" - not sent.${list.length > 1 ? ` Alternatives: ${list.slice(1).join(', ')}` : ''}` }
      : { state: 'error', text: 'Could not type into the answer box' };
  }

  let prompts = 0;
  let accepted = 0;
  let rejected = 0;
  let sends = 0;
  let key = '';
  let tried: Tried[] = [];
  let queue: string[] = [];
  let refills = 0;
  let stuck = 0;
  let idleSince = Date.now();
  /** After an answer was taken on a prompt: wait for a new prompt, or for the turn to come back. */
  let taken = false;
  let sawClosed = false;
  let takenAt = 0;
  const fresh = (list: string[]): string[] => {
    const seen = new Set(tried.map((t) => normaliseGuess(t.answer)));
    return list.filter((g) => !seen.has(normaliseGuess(g)));
  };
  const summary = (): string => `${prompts} prompt${prompts === 1 ? '' : 's'}, ${accepted} answer${accepted === 1 ? '' : 's'} taken, ${rejected} rejected`;

  while (sends < MAX_SENDS) {
    if (!(await io.checkpoint())) return { state: 'ok', text: `Stopped - ${summary()}` };
    const s = await io.state();
    if (!s) return { state: accepted ? 'ok' : 'low', text: `Done - ${summary()}` };
    if (taken && s.key === key) {
      // Same prompt after a taken answer. In a turn game the box closes and later reopens: play
      // again then. If it simply stays open, this prompt is done and nothing new is coming.
      if (!s.enabled) sawClosed = true;
      else if (sawClosed) taken = false;
      else if (Date.now() - takenAt > 8000) return { state: 'ok', text: `Done - ${summary()}` };
      if (taken) {
        await io.sleep(250);
        continue;
      }
    }
    if (s.key !== key) taken = false;
    if (!s.enabled) {
      // Someone else's turn, or the next prompt is on its way.
      if (Date.now() - idleSince > IDLE_MS) return { state: 'ok', text: `Nothing new for a while - ${summary()}` };
      await io.sleep(250);
      continue;
    }
    if (s.key !== key) {
      key = s.key;
      prompts++;
      tried = [];
      queue = [];
      refills = 0;
      io.progress(`Prompt ${prompts}: thinking`);
      queue = fresh(await io.guess(s.prompt, tried, FIRST));
    }
    if (!queue.length) {
      if (refills++ >= 3) return { state: 'low', text: `No answer was taken for "${s.prompt.slice(0, 60)}" - ${summary()}` };
      io.progress(`${tried.length} tried - asking for more`);
      queue = fresh(await io.guess(s.prompt, tried, REFILL));
      if (!queue.length) continue;
    }
    const answer = queue.shift()!;
    io.progress(`Sending "${answer}"`);
    const out = await io.send(answer);
    sends++;
    idleSince = Date.now();
    switch (out.kind) {
      case 'accepted':
        accepted++;
        stuck = 0;
        tried.push({ answer, result: `accepted${out.message ? ` (${out.message})` : ''}` });
        io.progress(`"${answer}" taken${out.message ? `: ${out.message.slice(0, 60)}` : ''}`);
        taken = true;
        sawClosed = false;
        takenAt = Date.now();
        break;
      case 'rejected':
        rejected++;
        stuck = 0;
        tried.push({ answer, result: out.message });
        break;
      case 'closed':
        tried.push({ answer, result: 'sent; the box closed' });
        break;
      case 'stuck':
        // It may have gone out: never again. Three in a row means the page is not taking answers.
        tried.push({ answer, result: 'sent, no verdict seen' });
        if (++stuck >= 3) return { state: 'error', text: `The page is not reacting to answers - ${summary()}` };
        break;
    }
  }
  return { state: 'low', text: `Stopped after ${MAX_SENDS} answers - ${summary()}` };
}
