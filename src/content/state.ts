// What the page says about itself, read after every submission in Auto Fill & Submit. Nothing here
// is site-specific: these are the conventions pages use to show that they are busy, that an answer
// was right or wrong, that a field was rejected, that the network failed, or that the activity is
// over. The background compares two of these (before and after) to decide what happened.

import { clean, hasLayout } from './dom';
import { deepQuery } from './snapshot';

export interface PageState {
  url: string;
  /** Changes when the question or screen changes, not when an answer is merely entered or a clock ticks. */
  key: string;
  /** A spinner, progress bar or aria-busy region is showing, or the document is still loading. */
  busy: boolean;
  /** Right/wrong feedback currently shown, with its words. */
  feedback: 'correct' | 'incorrect' | null;
  feedbackText: string;
  /** Messages about rejected fields (constraint checks, aria-invalid, alerts next to fields). */
  invalid: string[];
  /** A network or server failure message, or the browser is offline. */
  network: string;
  /** The activity says it is over (results, final score, "complete"). */
  completed: boolean;
  completedText: string;
  /** Controls that still take an answer (enabled fields, options) - 0 on a pure results screen. */
  open: number;
}

const INCORRECT = /\b(incorrect|wrong|not (quite|correct|right)|try again|oops|that'?s not it|no,? the (correct )?answer)\b/i;
const CORRECT = /(^|\W)(correct|right!|well done|great job|good job|nice( one)?|excellent|awesome|perfect|that'?s right|yes!)(\W|$)/i;
const NETWORK =
  /\b(network error|connection (lost|failed|error|problem)|failed to (load|fetch|save|send|submit)|could not (connect|reach|save|send|submit)|you('| a)re offline|no internet|server error|something went wrong|request (failed|timed out)|timed out|signal lost|please try again later|error \d{3})\b/i;
const COMPLETED =
  /\b((quiz|test|exam|exercise|lesson|activity|game|assignment|session|practice|round|level|dive|form) (is )?(complete|completed|finished|over|done)|you('ve| have) (finished|completed)|your (final )?(score|result)s? (is|are|:)|final score|you scored|you got \d+|all done|congratulations|response (has been|was) recorded|thanks? (you )?for (your (response|submission|answers?)|submitting|playing)|results?:? \d+ ?\/ ?\d+|\d+ ?\/ ?\d+ correct|game over)\b/i;

function shown(el: Element): boolean {
  if (!el.isConnected) return false;
  const html = el as HTMLElement;
  if (html.hidden || el.closest('[hidden],[aria-hidden=true],[data-form-pilot]')) return false;
  if (!hasLayout()) return true;
  const check = (el as any).checkVisibility;
  if (typeof check === 'function' && !check.call(el, { checkVisibilityCSS: true, visibilityProperty: true })) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

const textOf = (el: Element, cap = 200): string => clean((el as HTMLElement).innerText ?? el.textContent).slice(0, cap);

/** Elements whose job is to tell the user something: live regions, alerts, dialogs, toasts, headings. */
function messages(): Element[] {
  const sel =
    '[role=alert],[role=status],[role=alertdialog],[role=dialog],[aria-live]:not([aria-live=off]),output,dialog[open],h1,h2,h3,[role=heading],' +
    '[class*=feedback],[class*=result],[class*=score],[class*=toast],[class*=notice],[class*=message],[class*=error],[class*=alert],' +
    '[class*=correct],[class*=incorrect],[class*=wrong],[class*=success],[class*=complete],[class*=summary],[class*=reject]';
  return deepQuery(document, sel).filter(shown);
}

function busyNow(): boolean {
  if (document.readyState === 'loading') return true;
  const sel = '[aria-busy=true],[role=progressbar],progress,[class*=spinner],[class*=loading],[class*=loader],[class*=skeleton]';
  return deepQuery(document, sel).some((el) => {
    if (!shown(el)) return false;
    // A progress bar that shows how far through a quiz you are is not "loading": those carry a value.
    if ((el.getAttribute('role') === 'progressbar' || el.tagName === 'PROGRESS') && (el.hasAttribute('aria-valuenow') || el.hasAttribute('value'))) return false;
    // A big region marked "loading" for styling but full of content is not a spinner.
    return textOf(el, 400).length < 120;
  });
}

function invalidNow(): string[] {
  const out = new Set<string>();
  for (const f of deepQuery<HTMLInputElement>(document, 'input,textarea,select,[aria-invalid=true]')) {
    if (!shown(f)) continue;
    const aria = f.getAttribute('aria-invalid') === 'true';
    const native = 'validity' in f && f.willValidate && !f.validity.valid && f.matches?.(':user-invalid');
    if (!aria && !native) continue;
    const by = (f.getAttribute('aria-errormessage') || f.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .map((id) => (id ? document.getElementById(id) : null))
      .filter((e): e is HTMLElement => !!e && shown(e))
      .map((e) => textOf(e))
      .join(' ');
    out.add(clean(by || (native ? f.validationMessage : '') || 'a field was marked invalid').slice(0, 160));
  }
  for (const el of deepQuery(document, '[role=alert],[class*=error],[class*=invalid]')) {
    if (!shown(el)) continue;
    const t = textOf(el, 160);
    if (t && t.length < 160 && /\b(required|invalid|must|please (enter|fill|select|choose)|not a valid|too (short|long)|at least|at most)\b/i.test(t)) out.add(t);
  }
  return [...out].slice(0, 5);
}

const MESSAGE_SEL =
  '[role=alert],[role=status],[role=alertdialog],[aria-live]:not([aria-live=off]),output,[class*=feedback],[class*=result],[class*=message],[class*=error],[class*=correct],[class*=incorrect],[class*=wrong],[class*=toast],[class*=notice],[class*=reject]';

/** An element's text without the labels of controls inside it (a Next button appearing is not a new question). */
function ownText(el: Element): string {
  let t = textOf(el, 300);
  for (const b of el.querySelectorAll('button,[role=button],input[type=button],input[type=submit]')) {
    const label = clean(b.textContent || (b as HTMLInputElement).value);
    if (label) t = t.replace(label, '');
  }
  return clean(t).slice(0, 160);
}

/** Text of the screen that identifies the question: visible text minus digits (clocks, scores) and field values. */
function screenKey(): string {
  const parts: string[] = [location.pathname];
  for (const el of deepQuery(document, 'h1,h2,h3,legend,label,p,[role=heading],[class*=question],[class*=prompt],[class*=title]')) {
    // Messages about the answer (feedback, errors) are not part of what identifies the question.
    if (!shown(el) || el.closest(MESSAGE_SEL)) continue;
    const t = ownText(el).replace(/\d+/g, '#');
    if (t) parts.push(t);
    if (parts.length > 40) break;
  }
  const s = parts.join('|');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return `${location.pathname}#${(h >>> 0).toString(36)}`;
}

function openControls(): number {
  return deepQuery<HTMLInputElement>(document, 'input:not([type=hidden]):not([type=submit]):not([type=button]),textarea,select,[role=radio],[role=checkbox],[role=option],[draggable=true],[contenteditable=true]').filter(
    (el) => shown(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true',
  ).length;
}

export function pageState(): PageState {
  let feedback: PageState['feedback'] = null;
  let feedbackText = '';
  let network = typeof navigator !== 'undefined' && navigator.onLine === false ? 'the browser is offline' : '';
  let completedText = '';
  for (const el of messages()) {
    const t = textOf(el);
    if (!t || t.length > 200) continue;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (!network && NETWORK.test(t)) network = t;
    if (!completedText && COMPLETED.test(t)) completedText = t;
    if (!feedback) {
      if (INCORRECT.test(t) || /(^|[\s_-])(incorrect|wrong)([\s_-]|$)/i.test(cls)) [feedback, feedbackText] = ['incorrect', t];
      else if (CORRECT.test(t) || /(^|[\s_-])(correct|success)([\s_-]|$)/i.test(cls)) [feedback, feedbackText] = ['correct', t];
    }
  }
  return {
    url: location.href,
    key: screenKey(),
    busy: busyNow(),
    feedback,
    feedbackText,
    invalid: invalidNow(),
    network,
    completed: !!completedText,
    completedText,
    open: openControls(),
  };
}
