// Pages built like a word game: a prompt, one answer box and a send control, where each answer is
// accepted or rejected with a message ("already said", "not a word", "Correct!"), often on a
// clock. Recognised by shape, not by site: exactly one answer box on screen, nothing else to
// answer, and a way to send it. krillion.io's daily dive and Puffer Party have their own, exact
// modules; this one covers the many games and drills that look like them.

import { typeInto } from './act';
import { pickAdapter } from './adapters';
import { clean, hasLayout, wait } from './dom';
import { deepQuery } from './snapshot';

export interface QbState {
  prompt: string;
  /** Changes when the prompt changes. */
  key: string;
  value: string;
  /** The box takes input now (games disable it between turns). */
  enabled: boolean;
  /** Messages currently shown (verdicts, errors, scores). */
  message: string;
}

export type QbOutcome =
  /** Taken: the prompt moved on, the box was cleared without complaint, or a positive message. */
  | { kind: 'accepted'; message: string }
  | { kind: 'rejected'; message: string }
  /** The box is gone or disabled (results screen, someone else's turn). */
  | { kind: 'closed' }
  | { kind: 'stuck' };

/** Fields that are not answers: chat, search, log-in and personal details. */
const NOT_ANSWER = /chat|message|search|e-?mail|password|user ?name|your name|nick|phone|address|comment|coupon|promo|url|link/i;
const REJECT = /\b(not|no|already|invalid|wrong|incorrect|try again|unknown|isn'?t|doesn'?t|spelling|taken|used|repeat|nope|miss)\b|✗|❌/i;
const ACCEPT = /\b(correct|accepted|nice|great|good|yes|well done|right|points?|pts|landed|\+\d+)\b|✓|✔/i;

function shown(el: Element): boolean {
  if (!el.isConnected || el.closest('[hidden],[aria-hidden=true],[data-form-pilot]')) return false;
  if (!hasLayout()) return true;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
}

const labelOf = (el: HTMLElement): string =>
  clean([el.getAttribute('aria-label'), (el as HTMLInputElement).placeholder, el.getAttribute('name'), el.id, (el as HTMLInputElement).labels?.[0]?.textContent].filter(Boolean).join(' '));

/** The one answer box on screen, or null when there is not exactly one. */
function answerBox(): HTMLInputElement | HTMLTextAreaElement | null {
  if (pickAdapter()) return null; // ordinary forms (Google Forms, Socrative) have their own handling
  const fields = deepQuery<HTMLInputElement>(document, 'input,textarea,[contenteditable=true]').filter((el) => {
    if (el.tagName === 'INPUT' && !['text', 'search', ''].includes((el.getAttribute('type') ?? '').toLowerCase())) return false;
    return shown(el);
  });
  const answers = fields.filter((f) => !NOT_ANSWER.test(labelOf(f)) && f.tagName !== 'DIV');
  if (answers.length !== 1) return null;
  // Anything else to answer (options, lists, other editors) makes it an ordinary exercise.
  const others = deepQuery(document, 'input[type=radio],input[type=checkbox],select,[role=radio],[role=checkbox],[role=option],[draggable=true]').filter(shown);
  if (others.length) return null;
  return answers[0];
}

/** The control that sends the box: its form's submit button, or a button right next to it. */
function sendControl(box: HTMLElement): HTMLElement | null {
  const form = (box as HTMLInputElement).form;
  const inForm = [...(form?.querySelectorAll<HTMLElement>('button[type=submit],button:not([type]),input[type=submit]') ?? [])].find(shown);
  if (inForm) return inForm;
  let scope: HTMLElement | null = box.parentElement;
  for (let depth = 0; scope && depth < 3; depth++, scope = scope.parentElement) {
    const buttons = [...scope.querySelectorAll<HTMLElement>('button,[role=button],input[type=button]')].filter(
      (b) => shown(b) && !/chat|menu|settings|help|hint|skip|clear|close|leave|quit|share/i.test(clean(b.getAttribute('aria-label') ?? b.textContent)),
    );
    if (buttons.length === 1) return buttons[0];
    if (buttons.length > 1) break;
  }
  return null;
}

/** The prompt: the nearest heading or prompt-like text above the box, else the text around it. */
function promptOf(box: HTMLElement): string {
  const top = box.getBoundingClientRect().top;
  const candidates = deepQuery<HTMLElement>(document, '[class*=prompt],[class*=question],[class*=category],[class*=clue],h1,h2,h3,legend,label').filter(
    (el) => shown(el) && !el.contains(box) && !el.closest('[role=alert],[role=status],[aria-live]') && clean(el.textContent).length > 3,
  );
  const above = candidates.filter((el) => !hasLayout() || el.getBoundingClientRect().bottom <= top + 4);
  const pick = (above.length ? above : candidates).sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
  // Prefer elements named like a prompt over headings (a page title is a heading too).
  const named = pick.find((el) => /prompt|question|category|clue/i.test(typeof el.className === 'string' ? el.className : ''));
  return clean((named ?? pick[0])?.textContent).slice(0, 300);
}

function messages(box: HTMLElement): string {
  const sel = '[role=alert],[role=status],[aria-live]:not([aria-live=off]),output,[class*=reject],[class*=feedback],[class*=error],[class*=toast],[class*=verdict],[class*=result]';
  return clean(
    deepQuery<HTMLElement>(document, sel)
      .filter((el) => shown(el) && !el.contains(box))
      .map((el) => clean(el.textContent).slice(0, 120))
      .filter(Boolean)
      .join(' / '),
  ).slice(0, 300);
}

const hash = (s: string): string => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

/** A category prompt ("Name a fruit") or a running clock: the signs of a word game, not a form. */
const CATEGORY = /^(name|list|give|think of|type|enter|say|guess)\b.{0,20}\b(a|an|any|one|some|something|thing|word)\b|\bcategory\b/i;
function clock(): boolean {
  return deepQuery<HTMLElement>(document, '[class*=timer],[class*=clock],[class*=countdown],[role=timer],span,div,b,strong').some(
    (el) => el.children.length === 0 && shown(el) && (/timer|clock|countdown/i.test(typeof el.className === 'string' ? el.className : '') || el.getAttribute('role') === 'timer' || /^(\d{1,3}\s?s|\d{1,2}:\d{2})$/.test(clean(el.textContent))),
  );
}

export function qbState(): QbState | null {
  const box = answerBox();
  if (!box) return null;
  if (!sendControl(box) && !(box as HTMLInputElement).form && box.tagName !== 'INPUT') return null;
  const prompt = promptOf(box);
  if (!prompt || !(CATEGORY.test(prompt) || clock())) return null;
  return { prompt, key: hash(prompt.replace(/\d+/g, '#')), value: box.value, enabled: !box.disabled && !box.readOnly, message: messages(box) };
}

export async function qbType(answer: string): Promise<boolean> {
  const box = answerBox();
  return !!box && !box.disabled && !!(await typeInto(box, answer));
}

/** Types an answer, sends it (button, or Enter / the form's own submission) and reads the verdict. */
export async function qbSend(answer: string): Promise<QbOutcome> {
  const box = answerBox();
  if (!box || box.disabled) return { kind: 'closed' };
  const prompt = promptOf(box);
  const before = messages(box);
  if (!(await typeInto(box, answer))) return { kind: 'stuck' };
  await wait(150);
  // Some games take a valid answer as soon as it is typed.
  if (!box.isConnected || box.disabled || promptOf(box) !== prompt) return { kind: 'accepted', message: '' };

  const button = sendControl(box);
  if (button && !(button as HTMLButtonElement).disabled) button.click();
  else {
    for (const type of ['keydown', 'keypress', 'keyup']) box.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    (box as HTMLInputElement).form?.requestSubmit?.();
  }

  let cleared = 0;
  for (let t = 0; t < 6000; t += 100) {
    await wait(100);
    const now = answerBox();
    if (!now || now.disabled) {
      const msg = now ? messages(now) : '';
      return msg && msg !== before && REJECT.test(msg) && !ACCEPT.test(msg) ? { kind: 'rejected', message: msg } : { kind: 'accepted', message: msg !== before ? msg : '' };
    }
    if (promptOf(now) !== prompt) return { kind: 'accepted', message: '' };
    const msg = messages(now);
    if (msg && msg !== before) {
      if (REJECT.test(msg) && !ACCEPT.test(msg.replace(/\bnot\b.*$/i, ''))) return { kind: 'rejected', message: msg };
      if (ACCEPT.test(msg)) return { kind: 'accepted', message: msg };
    }
    // Cleared with no complaint for a while: taken.
    if (now.value.trim() === '') {
      if (++cleared >= 12) return { kind: 'accepted', message: msg !== before ? msg : '' };
    } else cleared = 0;
  }
  return { kind: 'stuck' };
}
