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

import { typeInto } from './act';
import { clean, wait } from './dom';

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
  /** Nothing visible happened in time; the guess may or may not have reached the game. */
  | { kind: 'stuck' };

export const isKrillion = (host = location.hostname): boolean => /(^|\.)krillion\.io$/.test(host);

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
 * Sends one guess (types it unless it is already in the box, then presses DIVE) and waits for the
 * game's verdict. Only ever called with the "play by itself" setting on.
 */
export async function krSend(guess: string): Promise<KrOutcome> {
  const box = input();
  if (!box || box.disabled || root()?.dataset.phase !== 'answering') return { kind: 'closed' };
  if (box.value.trim() !== guess.trim()) {
    // Editing the box clears the game's previous message, so whatever shows afterwards is about this guess.
    if (!(await typeInto(box, guess))) return { kind: 'stuck' };
    await wait(30);
  }
  const button = box.form?.querySelector<HTMLButtonElement>('button[type=submit]');
  if (button && !button.disabled) button.click();
  else if (box.form) box.form.requestSubmit();
  else return { kind: 'stuck' };

  const correctionBefore = text('#answer-correction');
  for (let t = 0; t < 7000; t += 80) {
    await wait(80);
    const phase = root()?.dataset.phase;
    if (phase !== 'answering') {
      // Landed (or the clock ran out while the guess was on its way): the result card follows shortly.
      for (let u = 0; u < 3500 && !landed(); u += 100) await wait(100);
      const hit = landed();
      return hit ? { kind: 'accepted', ...hit } : { kind: 'closed' };
    }
    const reject = text('.ds-reject');
    if (reject) return { kind: 'rejected', message: reject };
    const correction = text('#answer-correction');
    if (correction && correction !== correctionBefore) return { kind: 'correction', value: input()?.value ?? '' };
    if (/signal lost/i.test(document.body.textContent ?? '')) return { kind: 'rejected', message: 'signal lost' };
  }
  return { kind: 'stuck' };
}
