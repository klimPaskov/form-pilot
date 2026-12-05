// krillion.io: one prompt of the daily dive. Claude is asked for a ranked list of guesses (rarest
// valid answer first, safe ones last) while the prompt is still in its preview, so the first guess
// can go out the moment the clock starts. With "play by itself" on, each rejected guess is followed
// at once by the next; a spelling fix offered by the game is sent again to confirm it; and every
// guess and the game's verdict are remembered, so a later press never repeats one.
//
// Kept free of Chrome APIs so it can be tested with a fake page and a fake model.

import type { Tried } from '../ai/guess-prompt';
import { normaliseGuess } from '../ai/guess-prompt';
import type { KrOutcome, KrState } from '../content/krillion';
import type { StatusState } from '../shared/types';

export interface KrIo {
  state(): Promise<KrState | null>;
  type(guess: string): Promise<boolean>;
  send(guess: string): Promise<KrOutcome>;
  /** Ranked guesses for the prompt, none of them in `tried`. */
  guess(prompt: string, tried: Tried[], count: number): Promise<string[]>;
  /** What was tried for a prompt earlier (this browser session). */
  recall(key: string): Promise<Tried[]>;
  remember(key: string, tried: Tried[]): Promise<void>;
  cancelled(): boolean;
  progress(text: string): void;
  sleep(ms: number): Promise<void>;
}

export interface KrResult {
  state: StatusState;
  text: string;
}

/** Guesses asked for up front, and for each refill when all of them were rejected. */
const FIRST = 8;
const REFILL = 6;
const MAX_REFILLS = 2;
const MAX_SENDS = 24;

const keyOf = (s: KrState): string => `${s.round}|${s.prompt}`;

/** Waits for the answer box to open (the preview lasts 3 s); false if the round is not coming. */
async function untilAnswering(io: KrIo, ms: number): Promise<KrState | null> {
  for (let t = 0; t <= ms; t += 150) {
    const s = await io.state();
    if (s?.phase === 'answering') return s;
    if (!s || (s.phase !== 'preview' && s.phase !== 'intro')) return null;
    if (io.cancelled()) return null;
    await io.sleep(150);
  }
  return null;
}

/**
 * Plays the prompt on screen. `send`: the "play by itself" setting; without it the best guess is only
 * typed into the box and the alternatives are listed. Returns null when this is not a krillion round.
 */
export async function playKrillion(io: KrIo, send: boolean): Promise<KrResult | null> {
  const start = await io.state();
  if (!start) return null;
  if (start.phase !== 'preview' && start.phase !== 'answering') {
    return { state: 'error', text: start.phase === 'done' ? "Today's dive is finished" : 'No prompt is open - start the next one (DESCEND / BEGIN) first' };
  }
  const prompt = start.prompt;
  if (!prompt) return { state: 'error', text: 'Could not read the prompt' };
  const key = keyOf(start);
  const tried = await io.recall(key);
  const done = tried.find((t) => t.result === 'accepted');
  if (done) return { state: 'ok', text: `Already landed "${done.answer}" on this prompt` };

  let queue = await io.guess(prompt, tried, FIRST);
  if (io.cancelled()) return { state: 'error', text: 'Stopped' };
  if (!queue.length) return { state: 'error', text: 'Claude had no guess for this prompt' };

  if (!send) {
    if (!(await untilAnswering(io, 6000))) return { state: 'error', text: 'The answer box did not open' };
    const ok = await io.type(queue[0]);
    const rest = queue.slice(1, 5).join(', ');
    return ok
      ? { state: 'ok', text: `Typed "${queue[0]}" - press DIVE to send it.${rest ? ` If it is rejected, try: ${rest}` : ''}` }
      : { state: 'error', text: 'Could not type into the answer box' };
  }

  if (!(await untilAnswering(io, 6000))) return { state: 'error', text: 'The answer box did not open' };
  let refills = 0;
  let sends = 0;
  let stuck = 0;
  /** A guess to send before taking the next from the queue (a spelling fix to confirm, a resend). */
  let pending: string | null = null;
  const seen = new Set(tried.map((t) => normaliseGuess(t.answer)));
  const note = async (answer: string, result: string): Promise<void> => {
    tried.push({ answer, result });
    seen.add(normaliseGuess(answer));
    await io.remember(key, tried);
  };

  while (sends < MAX_SENDS) {
    if (io.cancelled()) return { state: 'error', text: `Stopped after ${sends} guess${sends === 1 ? '' : 'es'}` };
    let g: string | null = pending;
    pending = null;
    if (!g) {
      queue = queue.filter((q) => !seen.has(normaliseGuess(q)));
      if (!queue.length) {
        if (refills >= MAX_REFILLS) break;
        refills++;
        io.progress(`${tried.length} guesses rejected - asking for more`);
        queue = (await io.guess(prompt, tried, REFILL)).filter((q) => !seen.has(normaliseGuess(q)));
        if (!queue.length) break;
      }
      g = queue.shift()!;
    }
    sends++;
    io.progress(`Sending "${g}"`);
    const out = await io.send(g);
    switch (out.kind) {
      case 'accepted':
        await note(out.answer || g, 'accepted');
        return { state: 'ok', text: `"${out.answer || g}": ${out.tier}${out.points !== null ? `, +${out.points} points` : ''}` };
      case 'correction':
        // The game knows what was meant; sending the corrected spelling confirms it.
        await note(g, `corrected to "${out.value}"`);
        if (out.value && !seen.has(normaliseGuess(out.value))) pending = out.value;
        break;
      case 'rejected':
        if (/signal lost/i.test(out.message) && stuck < 2) {
          stuck++;
          pending = g; // the guess never arrived: send the same one again
          break;
        }
        await note(g, out.message);
        io.progress(`"${g}": ${out.message.replace(/^"[^"]*":\s*/, '').replace(/\s*try again\.?$/i, '')} - next guess`);
        break;
      case 'closed':
        return { state: 'low', text: `Time ran out after ${tried.length} rejected guess${tried.length === 1 ? '' : 'es'}` };
      case 'stuck':
        if (++stuck >= 2) return { state: 'error', text: 'The game did not respond to the guess' };
        pending = g;
        break;
    }
  }
  return { state: 'low', text: `No guess was accepted (${tried.length} tried)` };
}
