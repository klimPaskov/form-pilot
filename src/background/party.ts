// krillion.io Puffer Party, played on this player's turns. Answers for the
// category are asked for as soon as it appears - usually before the puffer reaches this player - so
// the first one goes out at once; a rejected answer ("already said") is followed by the next.
// Kept free of chrome.* for testing.

import type { Tried } from '../ai/guess-prompt';
import { normaliseGuess } from '../ai/guess-prompt';
import type { PartyOutcome, PartyState } from '../content/party';
import type { StatusState } from '../shared/types';

export interface PartyIo {
  state(): Promise<PartyState | null>;
  /** Waits until it is this player's turn, the round ends, or `ms` passes. */
  wait(ms: number): Promise<PartyState | null>;
  send(answer: string): Promise<PartyOutcome>;
  guess(prompt: string, tried: Tried[], count: number): Promise<string[]>;
  /** False when the run was stopped; waits while it is paused. */
  checkpoint(): Promise<boolean>;
  progress(text: string): void;
  sleep(ms: number): Promise<void>;
}

export interface PartyResult {
  state: StatusState;
  text: string;
}

const FIRST = 12;
const REFILL = 10;
const MAX_IDLE_MS = 20 * 60 * 1000;
/** Requests per category at most: each one costs tokens, and a category does run out of answers. */
const MAX_FETCHES = 5;

/**
 * Plays turns until stopped or the page is left. `send` false (Auto Fill): the answers are only
 * suggested - typing one here would already send it.
 */
export async function playParty(io: PartyIo, send: boolean): Promise<PartyResult> {
  let prompt = '';
  let queue: string[] = [];
  let tried: Tried[] = [];
  let pending: Promise<string[]> | null = null;
  let turns = 0;
  let idleSince = Date.now();
  let suggested = '';
  /** Requests made for the current category; `exhausted`: the last one brought nothing new. */
  let fetches = 0;
  let exhausted = false;
  const seen = (): Set<string> => new Set(tried.map((t) => normaliseGuess(t.answer)));
  const fresh = (list: string[]): string[] => {
    const s = seen();
    return list.filter((g) => !s.has(normaliseGuess(g)));
  };
  const fetchMore = (count: number): void => {
    // Without these limits a failing request, or a category with few answers left, would be
    // asked about again every second and a half for the rest of the round.
    if (pending || exhausted || fetches >= MAX_FETCHES) return;
    fetches++;
    const want = prompt;
    pending = io
      .guess(want, [...tried, ...queue.map((q) => ({ answer: q, result: 'queued, not sent yet' }))], count)
      .catch(() => null)
      .then((list) => {
        pending = null;
        // A failed request is retried (within MAX_FETCHES); an empty answer means the category is used up.
        if (!list || want !== prompt) return list ?? [];
        const added = fresh(list).filter((g) => !queue.some((q) => normaliseGuess(q) === normaliseGuess(g)));
        if (!added.length) exhausted = true;
        queue.push(...added);
        return list;
      });
  };

  for (;;) {
    if (!(await io.checkpoint())) return { state: 'ok', text: `Stopped after ${turns} turn${turns === 1 ? '' : 's'}` };
    const s = await io.wait(1500);
    if (!s) return { state: 'ok', text: `Left Puffer Party after ${turns} turn${turns === 1 ? '' : 's'}` };

    if (s.mode !== 'round') {
      if (Date.now() - idleSince > MAX_IDLE_MS) return { state: 'ok', text: `No game for 20 minutes - stopped after ${turns} turns` };
      io.progress(turns ? `${turns} turn${turns === 1 ? '' : 's'} played - waiting for the next game` : 'Waiting for the game to start');
      await io.sleep(800);
      continue;
    }
    idleSince = Date.now();

    // A new category: start fresh and fetch answers straight away, before the puffer comes round.
    if (s.prompt && s.prompt !== prompt) {
      prompt = s.prompt;
      queue = [];
      tried = [];
      pending = null;
      suggested = '';
      fetches = 0;
      exhausted = false;
      fetchMore(FIRST);
    }
    for (const said of s.said) if (!seen().has(normaliseGuess(said))) tried.push({ answer: said, result: 'already said by someone' });
    queue = fresh(queue);
    // Suggesting only (Auto Fill): top up when it is this player's turn, not whenever others talk.
    if (queue.length < 3 && (send || s.myTurn)) fetchMore(REFILL);
    if (!s.myTurn || !prompt) continue;

    if (!queue.length && pending) {
      io.progress('Thinking of an answer');
      await pending;
      queue = fresh(queue);
    }
    if (!queue.length) {
      io.progress('No answer left for this category');
      await io.sleep(400);
      continue;
    }

    if (!send) {
      const tip = queue.slice(0, 4).join(', ');
      if (tip !== suggested) io.progress(`Your turn - try: ${tip}`);
      suggested = tip;
      await io.sleep(400);
      continue;
    }

    const answer = queue.shift()!;
    io.progress(`Sending "${answer}"`);
    const out = await io.send(answer);
    switch (out.kind) {
      case 'passed':
        turns++;
        tried.push({ answer, result: 'said by you (accepted)' });
        io.progress(`"${answer}" passed the puffer (${turns} turn${turns === 1 ? '' : 's'})`);
        break;
      case 'rejected':
        tried.push({ answer, result: out.message });
        io.progress(`"${answer}": ${out.message.replace(/^.*?:\s*/, '')} - next answer`);
        break;
      case 'stuck':
        // It may or may not have gone out: never send it again.
        tried.push({ answer, result: 'sent, no verdict seen' });
        break;
      case 'closed':
        break;
    }
  }
}
