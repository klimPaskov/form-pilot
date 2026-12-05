// krillion.io Puffer Party: a live "pass the puffer" category game. Each player in turn names an
// answer in the category; a valid one passes the puffer on, a rejected one ("already said") keeps
// it. Read from its own markup (observed in live games, 2026-12-05):
//   .pf-root[data-mode]          lobby | round | door,  [data-phase] answering | preview
//   .pf-room-privacy[aria-label] the table's name and type
//   .pf-seat / .pf-seat.me       seats, with .pf-name; .me is the player on this browser
//   .ds-card .prompt             the category
//   input[aria-label="Your answer"]  enabled, placeholder "your puffer - type!" on your turn
//   button[aria-label="Send answer"] SEND; a valid answer can also go out as soon as it is typed
//   .ds-reject / .pf-status      the game's verdict ("“X”: already said") and whose turn it is
//   .pf-say                      the last answer each player gave
//
// The turn loop is in background/party.ts.

import { typeInto } from './act';
import { clean, wait } from './dom';

export interface PartyState {
  mode: string;
  phase: string;
  room: string;
  quickPlay: boolean;
  me: string;
  prompt: string;
  myTurn: boolean;
  /** Answers shown in the seats' speech bubbles right now. */
  said: string[];
}

export type PartyOutcome = { kind: 'passed' } | { kind: 'rejected'; message: string } | { kind: 'closed' } | { kind: 'stuck' };

export const isParty = (): boolean => /(^|\.)krillion\.io$/.test(location.hostname) && (location.pathname.startsWith('/party') || !!document.querySelector('.pf-root'));

const root = (): HTMLElement | null => document.querySelector<HTMLElement>('.pf-root');
const box = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('.pf-root input[aria-label="Your answer"]');
const sendButton = (): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>('.pf-root button[aria-label="Send answer"]');
const text = (sel: string): string => clean(document.querySelector(sel)?.textContent ?? '');

function myTurn(): boolean {
  const r = root();
  const b = box();
  return !!r && !!b && r.dataset.mode === 'round' && r.dataset.phase === 'answering' && !b.disabled && /your puffer/i.test(b.placeholder);
}

const verdict = (): string => clean([text('.pf-root .ds-reject'), text('.pf-root .pf-status')].filter(Boolean).join(' / '));

export function partyState(): PartyState | null {
  const r = root();
  if (!r) return null;
  const privacy = clean(document.querySelector('.pf-room-privacy')?.getAttribute('aria-label') ?? '');
  const settings = clean(document.querySelector('.pf-settings')?.textContent ?? '');
  const seats = [...document.querySelectorAll('.pf-seat')];
  const name = (s: Element): string => clean(s.querySelector('.pf-name')?.textContent ?? '');
  return {
    mode: r.dataset.mode ?? '',
    phase: r.dataset.phase ?? '',
    room: privacy,
    quickPlay: /QUICK PLAY/i.test(settings),
    me: name(seats.find((s) => s.classList.contains('me')) ?? document.createElement('i')),
    prompt: text('.pf-root .ds-card .prompt'),
    myTurn: myTurn(),
    said: [...document.querySelectorAll('.pf-root .pf-say')].map((e) => clean(e.textContent)).filter(Boolean),
  };
}

/** Waits (up to `ms`) until it is this player's turn or the game leaves the round; returns the state then. */
export async function partyWait(ms: number): Promise<PartyState | null> {
  for (let t = 0; t < ms; t += 120) {
    if (myTurn() || root()?.dataset.mode !== 'round') break;
    await wait(120);
  }
  return partyState();
}

/**
 * Enters one answer on this player's turn and reads the verdict. A valid answer may go out while it
 * is being typed; otherwise SEND is pressed. `passed`: the puffer moved on.
 */
export async function partySend(answer: string): Promise<PartyOutcome> {
  const b = box();
  if (!b || !myTurn()) return { kind: root()?.dataset.mode === 'round' ? 'stuck' : 'closed' };
  const before = verdict();
  await typeInto(b, answer);
  await wait(250);
  if (!myTurn()) return root()?.dataset.mode === 'round' ? { kind: 'passed' } : { kind: 'closed' };
  const send = sendButton();
  if (send && !send.disabled) send.click();
  for (let t = 0; t < 3000; t += 60) {
    await wait(60);
    if (!myTurn()) return root()?.dataset.mode === 'round' ? { kind: 'passed' } : { kind: 'closed' };
    const now = verdict();
    if (now !== before && /:|already|not|invalid|isn'?t|doesn'?t|unknown/i.test(now)) return { kind: 'rejected', message: now };
  }
  return { kind: 'stuck' };
}
