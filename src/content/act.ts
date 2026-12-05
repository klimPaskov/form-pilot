// Interaction for the general mode. Every action is tried through a ladder of input methods, from
// the most ordinary to the most forceful, and after each attempt the page is checked: the first
// method the page visibly reacts to wins. If none does, the result says what to retry with real,
// browser-generated input (see background/cdp.ts). Submit-like controls are refused outright.

import type { ActResult, Action, Trusted } from '../shared/agent';
import { clean, hasLayout, wait } from './dom';
import { canSubmit, controlKind, deepActive, elementOf, frameOffset, hit, isForbidden, isSubmit, newElementsSinceObserve, signature } from './snapshot';

interface Point {
  x: number;
  y: number;
}

const REFUSED_SUBMIT = 'refused: submitting, grading and moving on are left to you in this mode';
const REFUSED_DESTRUCTIVE = 'refused: Form Pilot never deletes, pays, signs out or leaves';
const refusal = (el: Element): string => (controlKind(el) === 'destructive' ? REFUSED_DESTRUCTIVE : REFUSED_SUBMIT);

// ---- learned preferences -------------------------------------------------------------------------------
/** Input methods that worked on this site before (per verb), tried first. Set by the background. */
let prefer: Record<string, string> = {};
export function setPrefer(p: Record<string, string>): void {
  prefer = p ?? {};
}
/** Marks a result as having pressed a submit-like control (Auto Fill & Submit only). */
const submitted = (r: ActResult, el: Element | null): ActResult => (el && r.ok && isSubmit(el) ? { ...r, submitted: true } : r);
const refuse = (detail: string): ActResult => ({ ok: false, changed: false, method: 'none', detail });

// ---- low-level events ----------------------------------------------------------------------------------------

function center(el: Element): Point {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function mouse(target: Element, type: string, p: Point, pressed = false): void {
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    ...(hasLayout() && { view: window }), // (test DOMs reject a view)
    clientX: p.x,
    clientY: p.y,
    screenX: p.x,
    screenY: p.y,
    button: 0,
    buttons: pressed ? 1 : 0,
  };
  const pointer = type.startsWith('pointer') && typeof PointerEvent !== 'undefined';
  target.dispatchEvent(pointer ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }) : new MouseEvent(type, init));
}

function touch(target: Element, type: string, p: Point): void {
  if (typeof Touch === 'undefined' || typeof TouchEvent === 'undefined') return;
  const t = new Touch({ identifier: 1, target, clientX: p.x, clientY: p.y, pageX: p.x + window.scrollX, pageY: p.y + window.scrollY, screenX: p.x, screenY: p.y });
  const live = type === 'touchend' ? [] : [t];
  target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: live, targetTouches: live, changedTouches: [t] }));
}

function key(target: Element, type: string, k: string): void {
  const code = k.length === 1 ? `Key${k.toUpperCase()}` : k === ' ' ? 'Space' : k;
  target.dispatchEvent(new KeyboardEvent(type, { key: k, code, bubbles: true, cancelable: true, composed: true }));
}

/** The element that actually receives a press at the middle of `el` (a child, or `el` when covered). */
function pressTarget(el: Element, p: Point): Element {
  const top = hit(p.x, p.y);
  if (!top) return el;
  for (let n: Node | null = top; n; n = n.parentNode ?? (n as ShadowRoot).host ?? null) if (n === el) return top;
  return el;
}

async function reveal(el: Element): Promise<void> {
  const r = el.getBoundingClientRect();
  if (r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth) return;
  (el as HTMLElement).scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
  await wait(120);
}

// ---- verification ------------------------------------------------------------------------------------------

let reference = '';
/** Remembers the page state an action starts from. */
function arm(): void {
  reference = signature();
}

/** True once the page differs from the armed state and stays different (not just a hover flicker). */
async function reacted(ms = 500): Promise<boolean> {
  for (let waited = 0; waited <= ms; waited += 70) {
    if (signature() !== reference) {
      await wait(140);
      return signature() !== reference;
    }
    await wait(70);
  }
  return false;
}

/** For the background worker, after it has sent real input. */
export async function changedSinceLastAction(): Promise<boolean> {
  return reacted(700);
}

function toTop(p: Point): Point | null {
  const off = frameOffset();
  return off ? { x: p.x + off.x, y: p.y + off.y } : null;
}

function trusted(kind: Trusted['kind'], a: Point, b?: Point, text?: string): Trusted | undefined {
  const p = toTop(a);
  const q = b ? toTop(b) : undefined;
  if (!p || (b && !q)) return undefined; // inside a cross-origin frame: position in the tab unknown
  return { kind, x: p.x, y: p.y, ...(q && { x2: q.x, y2: q.y }), ...(text !== undefined && { text }) };
}

// ---- click ------------------------------------------------------------------------------------------------

function pressSequence(target: Element, p: Point): void {
  mouse(target, 'pointerover', p);
  mouse(target, 'mouseover', p);
  mouse(target, 'pointerdown', p, true);
  mouse(target, 'mousedown', p, true);
  (target as HTMLElement).focus?.({ preventScroll: true });
  mouse(target, 'pointerup', p);
  mouse(target, 'mouseup', p);
  mouse(target, 'click', p);
}

async function clickElement(el: HTMLElement): Promise<ActResult> {
  if (isForbidden(el)) return refuse(refusal(el));
  return submitted(await clickLadder(el), el);
}

async function clickLadder(el: HTMLElement): Promise<ActResult> {
  await reveal(el);
  const p = center(el);
  const target = pressTarget(el, p);
  arm();
  // A method that worked here before goes first; the ladder continues as usual if it does not.
  if (prefer.click === 'touch') {
    touch(target, 'touchstart', p);
    touch(target, 'touchend', p);
    if (await reacted(350)) return { ok: true, changed: true, method: 'touch', detail: '' };
  } else if (prefer.click === 'direct click') {
    el.click();
    if (await reacted(350)) return { ok: true, changed: true, method: 'direct click', detail: '' };
  }
  pressSequence(target, p);
  if (el.tagName === 'CANVAS' || el.tagName === 'svg') return { ok: true, changed: false, unverifiable: true, method: 'pointer', detail: '' };
  if (await reacted()) return { ok: true, changed: true, method: 'pointer', detail: '' };
  // Covered by something else, or listening for touch only.
  if (target !== el) {
    el.click();
    if (await reacted(350)) return { ok: true, changed: true, method: 'direct click', detail: '' };
  }
  touch(target, 'touchstart', p);
  touch(target, 'touchend', p);
  if (await reacted(350)) return { ok: true, changed: true, method: 'touch', detail: '' };
  return { ok: true, changed: false, method: 'pointer', detail: 'the page did not react', trusted: trusted('click', p) };
}

async function clickPoint(p: Point): Promise<ActResult> {
  const target = hit(p.x, p.y);
  if (!target) return refuse('nothing at that position');
  if (isForbidden(target)) return refuse(refusal(target));
  arm();
  pressSequence(target, p);
  if (await reacted(400)) return submitted({ ok: true, changed: true, method: 'pointer', detail: '' }, target);
  // Inside a drawing nothing can be checked; anywhere else, an ignored click is worth retrying with real input.
  if (target.closest('canvas,svg')) return { ok: true, changed: false, unverifiable: true, method: 'pointer', detail: '' };
  return { ok: true, changed: false, method: 'pointer', detail: 'the page did not react', trusted: trusted('click', p) };
}

// ---- typing -----------------------------------------------------------------------------------------------

const norm = (s: string): string => clean(s).replace(/ /g, ' ');
const isField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement => el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';

function read(el: HTMLElement): string {
  return isField(el) ? el.value : typeof el.innerText === 'string' ? el.innerText : (el.textContent ?? '');
}

/** Whether the field now holds the text (browsers normalise numbers and dates, so those only need a value). */
function holds(el: HTMLElement, text: string): boolean {
  const now = norm(read(el));
  if (isField(el) && ['number', 'date', 'time', 'datetime-local', 'month', 'range'].includes(el.type)) return now !== '';
  return isField(el) ? now === norm(text) : now.includes(norm(text));
}

function setNative(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
}

const input = (el: Element, type: 'beforeinput' | 'input', inputType: string, data: string | null): boolean =>
  el.dispatchEvent(new InputEvent(type, { bubbles: true, cancelable: type === 'beforeinput', composed: true, inputType, data }));

function selectAll(el: HTMLElement): void {
  if (isField(el)) {
    try {
      el.select();
    } catch {
      /* some input types cannot be selected */
    }
    return;
  }
  const selection = window.getSelection?.();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** The editable thing a ref points at: itself, something inside it, or whatever it focuses when pressed. */
function editableOf(el: HTMLElement): HTMLElement | null {
  if (isField(el) || el.isContentEditable) return el;
  const inner = el.querySelector<HTMLElement>('input:not([type=hidden]),textarea,[contenteditable]:not([contenteditable=false])');
  if (inner) return inner;
  pressSequence(el, center(el));
  const active = deepActive() as HTMLElement | null;
  return active && (isField(active) || active.isContentEditable) ? active : null;
}

/**
 * Replaces the content of a field or editor with `text`, reading it back after each method:
 * direct value + input events, the browser's own editing command, per-key events, and for rich
 * editors `beforeinput` and paste. Returns the method that held, or null.
 */
export async function typeInto(el: HTMLElement, text: string): Promise<string | null> {
  el.focus?.({ preventScroll: true });
  const settle = async (): Promise<boolean> => {
    await wait(50); // one render: frameworks that reject the change put the old value back
    return holds(el, text);
  };

  if (isField(el)) {
    if (el.maxLength > 0) text = text.slice(0, el.maxLength);
    setNative(el, text);
    input(el, 'input', 'insertText', text);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (await settle()) return 'value';

    selectAll(el);
    if (document.execCommand?.('insertText', false, text) && (await settle())) return 'editing command';

    setNative(el, '');
    input(el, 'input', 'deleteContentBackward', null);
    for (const ch of text) {
      key(el, 'keydown', ch);
      key(el, 'keypress', ch);
      if (input(el, 'beforeinput', 'insertText', ch)) {
        setNative(el, el.value + ch);
        input(el, 'input', 'insertText', ch);
      }
      key(el, 'keyup', ch);
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return (await settle()) ? 'key events' : null;
  }

  selectAll(el);
  if (document.execCommand?.('insertText', false, text) && (await settle())) return 'editing command';

  selectAll(el);
  input(el, 'beforeinput', 'insertText', text);
  if (await settle()) return 'beforeinput';

  if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined') {
    selectAll(el);
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true, composed: true }));
    if (await settle()) return 'paste';
  }

  el.textContent = text;
  input(el, 'input', 'insertText', text);
  await wait(120); // an editor that keeps its own model would have re-rendered the old content by now
  return holds(el, text) ? 'content' : null;
}

async function typeAction(el: HTMLElement, text: string): Promise<ActResult> {
  await reveal(el);
  const field = editableOf(el);
  if (!field) return { ok: true, changed: false, method: 'none', detail: 'no editable field there', trusted: trusted('type', center(el), undefined, text) };
  arm();
  const method = await typeInto(field, text);
  if (method) return { ok: true, changed: true, method, detail: '' };
  return { ok: true, changed: false, method: 'none', detail: 'the field did not keep the text', trusted: trusted('type', center(field), undefined, text) };
}

// ---- dropdowns -----------------------------------------------------------------------------------------------

async function selectAction(el: HTMLElement, text: string): Promise<ActResult> {
  const select = (el.tagName === 'SELECT' ? el : el.querySelector('select')) as HTMLSelectElement | null;
  if (!select) return clickElement(el); // a custom dropdown: opening it shows its options next turn
  const want = norm(text).toLowerCase();
  const options = [...select.options];
  const option = options.find((o) => norm(o.textContent ?? '').toLowerCase() === want) ?? options.find((o) => want && norm(o.textContent ?? '').toLowerCase().includes(want));
  if (!option) return refuse(`no option named "${text}"`);
  select.value = option.value;
  option.selected = true;
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, changed: select.selectedOptions[0] === option, method: 'value', detail: '' };
}

// ---- dragging --------------------------------------------------------------------------------------------------

const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** The native drag-and-drop protocol, with a real DataTransfer. */
async function dragNative(src: Element, dst: Element, a: Point, b: Point): Promise<void> {
  if (typeof DataTransfer === 'undefined' || typeof DragEvent === 'undefined') return;
  const dataTransfer = new DataTransfer();
  const fire = (target: Element, type: string, p: Point): boolean =>
    target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, dataTransfer }));
  mouse(src, 'pointerdown', a, true);
  mouse(src, 'mousedown', a, true);
  fire(src, 'dragstart', a);
  await wait(40);
  fire(src, 'drag', a);
  fire(dst, 'dragenter', b);
  fire(dst, 'dragover', b);
  await wait(40);
  fire(dst, 'dragover', b);
  fire(dst, 'drop', b);
  fire(src, 'dragend', b);
}

/** Press, move in small steps, release - what pointer- and mouse-based drag libraries listen for. */
async function dragPointer(src: Element, a: Point, b: Point): Promise<void> {
  mouse(src, 'pointerover', a);
  mouse(src, 'pointerdown', a, true);
  mouse(src, 'mousedown', a, true);
  await wait(130); // libraries that wait for a short hold before a drag starts
  const move = (p: Point): void => {
    const under = hit(p.x, p.y) ?? document.body;
    mouse(under, 'pointermove', p, true);
    mouse(under, 'mousemove', p, true);
    // A source that captured the pointer hears moves on itself, wherever the pointer is.
    if (under !== src && !src.contains(under)) mouse(src, 'pointermove', p, true);
  };
  for (const t of [0.02, 0.06, 0.12, 0.25, 0.4, 0.55, 0.7, 0.85, 0.95, 1, 1]) {
    move(lerp(a, b, t));
    await wait(18);
  }
  await wait(60);
  const under = hit(b.x, b.y) ?? document.body;
  mouse(under, 'pointerup', b);
  mouse(under, 'mouseup', b);
  if (under !== src && !src.contains(under)) mouse(src, 'pointerup', b);
}

async function dragTouch(src: Element, a: Point, b: Point): Promise<void> {
  touch(src, 'touchstart', a);
  await wait(130);
  for (const t of [0.05, 0.2, 0.4, 0.6, 0.8, 1, 1]) {
    touch(src, 'touchmove', lerp(a, b, t));
    await wait(18);
  }
  touch(src, 'touchend', b);
}

async function dragAction(src: Element, a: Point, dst: Element | null, b: Point): Promise<ActResult> {
  const target = dst ?? hit(b.x, b.y) ?? document.body;
  const native = !!src.closest('[draggable=true]');
  arm();
  const attempts: [string, () => Promise<void>][] = [
    ['drag and drop events', () => dragNative(src, target, a, b)],
    ['pointer drag', () => dragPointer(src, a, b)],
    ['touch drag', () => dragTouch(src, a, b)],
  ];
  // Start with the protocol the element advertises, or the one that worked on this site before.
  if (!native) attempts.push(attempts.shift()!);
  const known = attempts.findIndex(([m]) => m === prefer.drag);
  if (known > 0) attempts.unshift(...attempts.splice(known, 1));
  for (const [method, run] of attempts) {
    await run();
    if (await reacted(450)) return { ok: true, changed: true, method, detail: '' };
  }
  return { ok: true, changed: false, method: 'none', detail: 'the page did not react to dragging', trusted: trusted('drag', a, b) };
}

// ---- keys, scrolling ------------------------------------------------------------------------------------------

const KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'Escape', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', ' ']);

async function keyAction(el: HTMLElement | undefined, name: string): Promise<ActResult> {
  const k = name === 'Space' ? ' ' : name;
  // Enter is how forms are submitted from the keyboard: only available when the run may submit.
  if (k === 'Enter' && canSubmit()) return enterKey(el);
  if (!KEYS.has(k)) return refuse(k === 'Enter' ? REFUSED_SUBMIT : `key "${name}" is not available`);
  const target = el ?? (deepActive() as HTMLElement | null) ?? document.body;
  el?.focus?.({ preventScroll: true });
  arm();
  key(target, 'keydown', k);
  key(target, 'keyup', k);
  if (await reacted(350)) return { ok: true, changed: true, method: 'key events', detail: '' };
  return { ok: true, changed: false, method: 'key events', detail: 'the page did not react', trusted: trusted('key', center(target), undefined, k) };
}

async function enterKey(el: HTMLElement | undefined): Promise<ActResult> {
  const target = el ?? (deepActive() as HTMLElement | null) ?? document.body;
  el?.focus?.({ preventScroll: true });
  arm();
  key(target, 'keydown', 'Enter');
  key(target, 'keypress', 'Enter');
  key(target, 'keyup', 'Enter');
  // A field inside a form: Enter submits it, as the browser would (implicit submission).
  const form = (target as HTMLInputElement).form;
  if (!(await reacted(400)) && form && target.tagName === 'INPUT') form.requestSubmit?.();
  const changed = await reacted(500);
  return { ok: true, changed, submitted: true, method: 'key events', detail: changed ? '' : 'the page did not react', ...(changed ? {} : { trusted: trusted('key', center(target), undefined, 'Enter') }) };
}

// ---- entry point ------------------------------------------------------------------------------------------------

/** Carries out one action. `scale` is screenshot pixels per CSS pixel (coordinates arrive in screenshot pixels). */
export async function perform(a: Action, scale = 1): Promise<ActResult> {
  const result = await carryOut(a, scale);
  if (result.ok && a.do !== 'wait' && a.do !== 'scroll') {
    const appeared = newElementsSinceObserve();
    if (appeared.length) result.appeared = appeared.slice(0, 6);
  }
  return result;
}

async function carryOut(a: Action, scale: number): Promise<ActResult> {
  const off = frameOffset() ?? { x: 0, y: 0 };
  const local = (x: number, y: number): Point => ({ x: x / scale - off.x, y: y / scale - off.y });
  const el = a.ref ? elementOf(a.ref) : undefined;
  if (a.ref && !el) return refuse(`element [${a.ref}] is no longer on the page`);
  const hasPoint = a.x > 0 || a.y > 0;

  switch (a.do) {
    case 'click':
      if (el) return clickElement(el);
      return hasPoint ? clickPoint(local(a.x, a.y)) : refuse('click needs a ref or a position');
    case 'type':
      if (!el) return refuse('type needs a ref');
      return typeAction(el, a.text);
    case 'select':
      if (!el) return refuse('select needs a ref');
      return selectAction(el, a.text);
    case 'drag': {
      if (el) await reveal(el);
      const from = el ? center(el) : hasPoint ? local(a.x, a.y) : null;
      const src = el ?? (from && hit(from.x, from.y));
      if (!from || !src) return refuse('drag needs a ref or a start position');
      const dst = a.to ? elementOf(a.to) : undefined;
      if (a.to && !dst) return refuse(`element [${a.to}] is no longer on the page`);
      if (!dst && !(a.x2 > 0 || a.y2 > 0)) return refuse('drag needs a target');
      if (dst && isForbidden(dst)) return refuse(refusal(dst));
      return dragAction(pressTarget(src, from), from, dst ?? null, dst ? center(dst) : local(a.x2, a.y2));
    }
    case 'key':
      return keyAction(el, a.text);
    case 'scroll': {
      arm();
      window.scrollBy({ top: (a.y || 400) / scale, behavior: 'instant' as ScrollBehavior });
      await wait(250);
      return { ok: true, changed: true, method: 'scroll', detail: '' };
    }
    default:
      await wait(700);
      return { ok: true, changed: true, method: 'wait', detail: '' };
  }
}
