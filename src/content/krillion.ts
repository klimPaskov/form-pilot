// krillion.io, the daily "rarest answer" dive. Seven prompts, each with a short preview and then 25
// seconds to land one accepted answer; a rejected guess ("no echo", "Check your spelling.", or the
// game's own reason) can be followed by another until the clock runs out. A spelling fix is put in
// the box and must be sent again to count.
//
// The page is read through its own markup (verified against the live site on 2026-12-05):
//   .ds-root[data-phase]      intro | preview | answering | feedback | done
//   .ds-card .prompt          the prompt text
//   input[aria-label="Your answer"] inside a form whose submit button is "DIVE"
//   .ds-reject                a rejection message, cleared as soon as the box is edited
//   #answer-correction        a suggested spelling, filled into the box
//   .ds-landed .tname/.tpts   the tier and points once an answer has landed
//   .ds-dive-btn              DIVE; shows "…" and is disabled while a guess is on its way, and
//                             the game ignores typing meanwhile (read from its code, 2026-12-05)

import { typeInto } from './act';
import { clean, wait } from './dom';
import { isParty } from './party';

export type KrPhase = 'intro' | 'preview' | 'answering' | 'feedback' | 'done' | 'unknown';

export interface KrState {
  phase: KrPhase;
  prompt: string;
  /** "PROMPT 3 OF 7"-style position, when shown. */
  round: string;
  value: string;
}

export type KrOutcome =
  | { kind: 'accepted'; tier: string; points: number | null; answer: string }
  | { kind: 'rejected'; message: string }
  | { kind: 'correction'; value: string }
  /** The round ended (time ran out) or the box is gone. */
  | { kind: 'closed' }
  /** No verdict. `notSent`: the guess certainly did not go out (the game was busy or ignored it). */
  | { kind: 'stuck'; notSent: boolean };

/**
 * Puffer Party (krillion.io/party) reuses some of the dive's markup but is a different game: it has
 * its own module (party.ts), so the dive code must not take it for a dive.
 */
export const isKrillion = (host = location.hostname): boolean => /(^|\.)krillion\.io$/.test(host) && !isParty();

const root = (): HTMLElement | null => document.querySelector<HTMLElement>('.ds-root');
const input = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('input[aria-label="Your answer"]');
const text = (sel: string): string => clean(document.querySelector(sel)?.textContent ?? '');

export function krState(): KrState | null {
  const r = root();
  if (!r) return null;
  const phase = (r.dataset.phase ?? 'unknown') as KrPhase;
  const roundEl = [...document.querySelectorAll('div,span')].find((e) => e.children.length === 0 && /^PROMPT \d+ OF \d+$/i.test(clean(e.textContent ?? '')));
  return { phase, prompt: text('.ds-card .prompt'), round: clean(roundEl?.textContent ?? ''), value: input()?.value ?? '' };
}

/** Puts a guess in the box without sending it. */
export async function krType(guess: string): Promise<boolean> {
  const box = input();
  if (!box || box.disabled) return false;
  return !!(await typeInto(box, guess));
}

function landed(): { tier: string; points: number | null; answer: string } | null {
  const tier = text('.ds-landed .tname');
  if (!tier) return null;
  const pts = /([+-]?\d+)\s*PTS/i.exec(text('.ds-landed .tpts'));
  return { tier, points: pts ? Number(pts[1]) : null, answer: text('.ds-chip').replace(/^[“"]|[”"]$/g, '') };
}

/**
 * After a prompt's result: presses DESCEND (next prompt) or SURFACE (end of the dive) once the game
 * offers it, after a short pause so the result can be seen. Only with "Play the whole dive" on.
 */
export async function krNext(): Promise<'next' | 'done' | 'none'> {
  // Up to the rest of a 25-second clock (if the guesses ran out early), then the result animation.
  for (let t = 0; t < 45000; t += 100) {
    const phase = root()?.dataset.phase;
    if (phase === 'answering') {
      await wait(100);
      continue;
    }
    if (phase !== 'feedback') return 'none';
    const b = [...document.querySelectorAll<HTMLButtonElement>('.ds-next-btn')].find((x) => /DESCEND|SURFACE/i.test(x.textContent ?? ''));
    if (b) {
      await wait(1500);
      if (!b.isConnected || root()?.dataset.phase !== 'feedback') return 'none';
      const done = /SURFACE/i.test(b.textContent ?? '');
      b.click();
      return done ? 'done' : 'next';
    }
    await wait(100);
  }
  return 'none';
}

const button = (): HTMLButtonElement | null =>
  input()?.form?.querySelector<HTMLButtonElement>('button[type=submit]') ?? document.querySelector<HTMLButtonElement>('.ds-dive-btn');
const answering = (): boolean => root()?.dataset.phase === 'answering';
/**
 * While a guess is on its way the game shows "…" on the DIVE button and ignores both typing and
 * DIVE: anything done then is lost, or (worse) the game sends its own copy of the previous guess.
 */
const sending = (): boolean => {
  const b = button();
  return !!b && /^…|^\.\.\.$/.test(clean(b.textContent ?? ''));
};

/** Waits until the game is idle (not sending) and still taking answers. */
async function idle(ms: number): Promise<boolean> {
  for (let t = 0; t < ms; t += 50) {
    if (!answering()) return false;
    if (!sending()) return true;
    await wait(50);
  }
  return false;
}

async function result(): Promise<KrOutcome> {
  if (!answering()) {
    // Landed (or the clock ran out while the guess was on its way): the result card follows shortly.
    for (let u = 0; u < 4000 && !landed(); u += 100) await wait(100);
    const hit = landed();
    // A prompt that ran out of time shows a result card too, but with no answer and no points.
    return hit && hit.answer && hit.points !== 0 ? { kind: 'accepted', ...hit } : { kind: 'closed' };
  }
  const correction = text('#answer-correction');
  if (correction) return { kind: 'correction', value: input()?.value.trim() ?? '' };
  const reject = text('.ds-reject');
  if (reject) return { kind: 'rejected', message: reject };
  return { kind: 'stuck', notSent: false };
}

/**
 * Sends one guess and waits for the game's verdict, following the game's own send cycle: wait until
 * it is idle, type the guess and check the game took it, press DIVE, see the send start ("…"), wait
 * for it to finish, then read what the game says. Only called with "play by itself" on.
 * `notSent` outcomes never reached the game and may be retried; any other did.
 */
export async function krSend(guess: string): Promise<KrOutcome> {
  if (!(await idle(9000))) return answering() ? { kind: 'stuck', notSent: true } : { kind: 'closed' };
  const box = input();
  if (!box || box.disabled) return { kind: 'closed' };
  if (box.value.trim() !== guess.trim()) {
    // Typing clears the game's previous message and correction, so what shows next is about this guess.
    await typeInto(box, guess);
    await wait(40);
    if (box.value.trim() !== guess.trim()) return { kind: 'stuck', notSent: true };
  }
  const b = button();
  for (let t = 0; t < 1000 && b?.disabled; t += 50) await wait(50);
  if (!b || b.disabled) return { kind: 'stuck', notSent: true };
  const before = { reject: text('.ds-reject'), correction: text('#answer-correction') };
  b.click();

  // The send starts within a frame or two: "…" on the button (and the old message cleared).
  let started = false;
  for (let t = 0; t < 1500 && !started; t += 30) {
    await wait(30);
    started = sending() || !answering() || text('.ds-reject') !== before.reject || text('#answer-correction') !== before.correction;
  }
  if (!started) return { kind: 'stuck', notSent: true };
  // The game gives up on its own request after 5 s and says "signal lost. resend" at 6.5 s.
  for (let t = 0; t < 8000 && answering() && sending(); t += 50) await wait(50);
  await wait(60); // one render for the verdict to show
  return result();
}
