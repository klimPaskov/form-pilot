// Interface understanding for the general mode: turns whatever is on screen into an outline of text
// and numbered, actionable elements. Nothing here is site-specific. Elements are found by what they
// are (native controls, ARIA roles), by how they behave (draggable, editable, clickable cursor) and
// by common visual conventions (dashed drop zones), through open shadow roots as well.

import type { Observation } from '../shared/agent';
import { clean, hasLayout } from './dom';

export interface Elem {
  ref: number;
  role: string;
  name: string;
  value?: string;
  flags: string[];
  x: number;
  y: number;
  w: number;
  h: number;
}

const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'TITLE', 'IFRAME']);
const INLINE = new Set('SPAN B I EM STRONG SUB SUP A U CODE SMALL MARK FONT LABEL ABBR Q S BIG'.split(' '));
const WIDGET_ROLES = new Set(
  'button radio checkbox switch option tab menuitem menuitemradio menuitemcheckbox textbox searchbox combobox slider spinbutton link treeitem'.split(' '),
);
/** Roles whose text is their label: nothing inside them is listed separately. */
const LEAF = new Set([...WIDGET_ROLES, 'dropdown', 'canvas', 'graphic']);
const DRAG_HINT = /(^|[\s_-])(draggable|drag-item|dnd-item|sortable-item)([\s_-]|$)/i;
const DROP_HINT = /(^|[\s_-])(dropzone|drop-zone|droppable|drop-target|drop-area)([\s_-]|$)/i;

/** Controls that submit, grade or move on. Refused unless the run may submit (Auto Fill & Submit). */
export const ADVANCE = /^(submit|send|finish|turn in|hand in|check( my)?( answers?| work)?|grade|done|complete|save|confirm|next|continue|skip)\b/i;
/** Controls that destroy, spend or leave. Never used, in any mode. */
export const DESTRUCTIVE =
  /^(log ?out|sign ?out|delete|remove|pay|buy|purchase|order|checkout|subscribe|unsubscribe|leave|quit|exit|close (my )?account|cancel (my )?(subscription|account|order)|reset)\b/i;

// ---- run policy: what the executor may press ----------------------------------------------------------
let submitAllowed = false;
/** Auto Fill & Submit turns this on for the length of a run; everything else leaves it off. */
export function setSubmitAllowed(on: boolean): void {
  submitAllowed = on;
}
export const canSubmit = (): boolean => submitAllowed;

// ---- element registry: refs stay stable for the lifetime of the page ---------------------------------
const byRef = new Map<number, Element>();
const refOf = new WeakMap<Element, number>();
let nextRef = 1;

function refFor(el: Element): number {
  let ref = refOf.get(el);
  if (!ref) {
    ref = nextRef++;
    refOf.set(el, ref);
    byRef.set(ref, el);
  }
  return ref;
}

/** What each ref was when it was last listed: frameworks that re-render replace elements, and a
 * ref whose element is gone is re-bound to the element now in its place (same role, label and
 * position among its namesakes). */
const identity = new Map<number, string>();
const keyOf = (role: string, name: string): string => `${role}|${name}`;

export function elementOf(ref: number): HTMLElement | undefined {
  const el = byRef.get(ref);
  if (el?.isConnected) return el as HTMLElement;
  const id = identity.get(ref);
  if (!id) return undefined;
  const fresh = scan().elems;
  const now = fresh.find((e) => e.ref !== ref && identity.get(e.ref) === id);
  if (!now) return undefined;
  const replacement = byRef.get(now.ref)!;
  byRef.set(ref, replacement);
  refOf.set(replacement, ref);
  return replacement as HTMLElement;
}

// ---- shadow-DOM aware helpers --------------------------------------------------------------------------

/** querySelectorAll that also looks inside open shadow roots. */
export function deepQuery<T extends Element>(root: ParentNode, selector: string, out: T[] = []): T[] {
  for (const el of root.querySelectorAll<T>(selector)) out.push(el);
  for (const host of root.querySelectorAll('*')) if (host.shadowRoot) deepQuery(host.shadowRoot, selector, out);
  return out;
}

/** The innermost element at a viewport point, looking through shadow roots. */
export function hit(x: number, y: number): Element | null {
  let el = document.elementFromPoint?.(x, y) ?? null;
  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  return el;
}

/** The focused element, looking through shadow roots. */
export function deepActive(): Element | null {
  let el: Element | null = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

function visible(el: Element): boolean {
  const check = (el as any).checkVisibility;
  return typeof check === 'function' ? check.call(el, { checkVisibilityCSS: true, visibilityProperty: true }) : !(el as HTMLElement).hidden;
}

// ---- what an element is ----------------------------------------------------------------------------------

function big(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width >= 120 && r.height >= 80;
}

/** The role under which an element is offered to the model, or '' if it is not actionable. */
function kindOf(el: Element): string {
  const tag = el.tagName;
  const role = el.getAttribute('role') ?? '';
  if (tag === 'INPUT') {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (type === 'hidden' || type === 'file') return '';
    if (type === 'checkbox' || type === 'radio') return type;
    if (type === 'range') return 'slider';
    return ['button', 'submit', 'reset', 'image'].includes(type) ? 'button' : 'textbox';
  }
  if (tag === 'TEXTAREA') return 'textbox';
  if (tag === 'SELECT') return 'dropdown';
  if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
  if (WIDGET_ROLES.has(role)) return role;
  const editable = el.getAttribute('contenteditable');
  if (editable !== null && editable !== 'false') {
    return el.parentElement?.closest('[contenteditable]:not([contenteditable=false])') ? '' : 'textbox';
  }
  if (tag === 'A') {
    // Real links navigate away, which this mode never does; script-driven anchors are buttons.
    const href = el.getAttribute('href');
    if (href !== null) return href === '#' || href === '' || href.startsWith('javascript:') ? 'button' : '';
  }
  if ((tag === 'CANVAS' || tag === 'svg') && hasLayout() && getComputedStyle(el).pointerEvents === 'none') return ''; // decoration
  if (tag === 'CANVAS') return big(el) ? 'canvas' : '';
  if (tag === 'svg') return big(el) && !el.querySelector('[role],[tabindex],[onclick],[draggable=true]') ? 'graphic' : '';
  if (el.getAttribute('draggable') === 'true') return 'draggable';
  const cls = typeof el.className === 'string' ? el.className : '';
  if (el.hasAttribute('data-rbd-draggable-id') || el.hasAttribute('data-rfd-draggable-id') || DRAG_HINT.test(cls)) return 'draggable';
  if (el.hasAttribute('data-rbd-droppable-id') || el.hasAttribute('aria-dropeffect') || DROP_HINT.test(cls)) return 'dropzone';
  if (el.hasAttribute('onclick') || (el.hasAttribute('tabindex') && (el as HTMLElement).tabIndex >= 0)) return 'clickable';
  if (!hasLayout()) return '';
  // Behavioural and visual cues: a pointer/grab cursor that starts at this element, a dashed outline.
  const style = getComputedStyle(el);
  const cursor = style.cursor;
  if (cursor === 'pointer' || cursor === 'grab' || cursor === 'move' || cursor === 'crosshair') {
    const parent = el.parentElement;
    if (!parent || getComputedStyle(parent).cursor !== cursor) return cursor === 'pointer' ? 'clickable' : 'draggable';
  }
  // Pages written for touch often mark what can be dragged only by switching off touch scrolling on it.
  if (style.touchAction === 'none' && (!el.parentElement || getComputedStyle(el.parentElement).touchAction !== 'none')) return 'draggable';
  if (style.borderTopStyle === 'dashed' && style.borderTopWidth !== '0px' && el.getBoundingClientRect().width >= 30) return 'dropzone';
  return '';
}

function textOf(el: Element, cap = 90): string {
  const html = el as HTMLElement;
  return clean(typeof html.innerText === 'string' ? html.innerText : el.textContent).slice(0, cap);
}

function byIds(el: Element, attr: string): string {
  const ids = el.getAttribute(attr);
  if (!ids) return '';
  const root = el.getRootNode() as Document | ShadowRoot;
  return clean(ids.split(/\s+/).map((id) => root.getElementById?.(id)?.textContent ?? '').join(' ')).slice(0, 90);
}

function nameOf(el: Element, role: string): string {
  const labelled = byIds(el, 'aria-labelledby') || clean(el.getAttribute('aria-label'));
  if (labelled) return labelled.slice(0, 90);
  const input = el as HTMLInputElement;
  if (role === 'textbox' || role === 'dropdown' || role === 'slider' || role === 'checkbox' || role === 'radio') {
    const label = input.labels?.length ? clean([...input.labels].map((l) => l.textContent).join(' ')) : clean(el.closest('label')?.textContent);
    if (label) return label.slice(0, 90);
    const hint = clean(el.getAttribute('placeholder') ?? el.getAttribute('title') ?? el.getAttribute('name'));
    if (hint || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return hint.slice(0, 90);
    return role === 'textbox' ? '' : textOf(el);
  }
  if (el.tagName === 'INPUT') return clean(input.value || el.getAttribute('title')).slice(0, 90);
  return textOf(el) || clean(el.getAttribute('title') ?? el.querySelector('img')?.getAttribute('alt')).slice(0, 90);
}

function valueOf(el: Element, role: string): string | undefined {
  if (role === 'dropdown') {
    const select = el as HTMLSelectElement;
    const options = [...select.options].map((o) => clean(o.textContent)).filter(Boolean);
    return `${clean(select.selectedOptions[0]?.textContent)}" options: "${options.slice(0, 15).join(' | ')}`;
  }
  if (role === 'textbox' || role === 'searchbox' || role === 'slider' || role === 'spinbutton' || role === 'combobox') {
    return 'value' in el ? String((el as HTMLInputElement).value).slice(0, 120) : textOf(el, 120);
  }
  return undefined;
}

/** What pressing this element would do: destroy/spend/leave, submit/move on, or neither. */
export function controlKind(el: Element): 'destructive' | 'advance' | '' {
  const control = el.closest('button,input,[role=button],a') ?? el;
  const button = control as HTMLButtonElement;
  const label = clean(control.getAttribute('aria-label')) || clean(control.textContent) || clean(button.value);
  if (label.length <= 40 && DESTRUCTIVE.test(label)) return 'destructive';
  if ((control.tagName === 'BUTTON' || control.tagName === 'INPUT') && button.type === 'submit' && !!button.form) return 'advance';
  return label.length <= 40 && ADVANCE.test(label) ? 'advance' : '';
}

/** Whether the executor must refuse this element under the current policy. */
export function isForbidden(el: Element): boolean {
  const kind = controlKind(el);
  return kind === 'destructive' || (kind === 'advance' && !submitAllowed);
}

/** A press on this element submits (only reachable when submitting is allowed). */
export const isSubmit = (el: Element): boolean => controlKind(el) === 'advance';

function flagsOf(el: Element, role: string): string[] {
  const flags: string[] = [];
  const input = el as HTMLInputElement;
  const on = (a: string): boolean => el.getAttribute(a) === 'true';
  if ((el.tagName === 'INPUT' && input.checked) || on('aria-checked') || on('aria-pressed') || on('aria-selected')) flags.push('checked');
  if (input.disabled || on('aria-disabled')) flags.push('disabled');
  if (on('aria-expanded')) flags.push('expanded');
  if (role !== 'draggable' && el.getAttribute('draggable') === 'true') flags.push('draggable');
  if (isForbidden(el)) flags.push('forbidden');
  else if (isSubmit(el)) flags.push('submit');
  return flags;
}

// ---- the scan ----------------------------------------------------------------------------------------------

interface Scan {
  lines: string[];
  elems: Elem[];
  /** Per-element state, for telling whether an action changed anything. */
  state: string[];
}

function render(e: Elem, scale: number, dx: number, dy: number): string {
  const cx = Math.round((e.x + e.w / 2 + dx) * scale);
  const cy = Math.round((e.y + e.h / 2 + dy) * scale);
  const size = e.role === 'canvas' || e.role === 'graphic' ? ` size ${Math.round(e.w * scale)}x${Math.round(e.h * scale)}` : '';
  return `[${e.ref}] ${e.role} "${e.name}"${e.value !== undefined ? ` = "${e.value}"` : ''} @${cx},${cy}${size}${e.flags.length ? ` (${e.flags.join(', ')})` : ''}`;
}

function scan(scale = 1, dx = 0, dy = 0): Scan {
  const layout = hasLayout();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const lines: string[] = [];
  const elems: Elem[] = [];
  const state: string[] = [];
  let buffer = '';
  let budget = 8000; // nodes
  const seen = new Map<string, number>(); // role|name -> how many so far

  const flush = (): void => {
    const text = clean(buffer);
    buffer = '';
    if (text) lines.push(text.slice(0, 300));
  };
  const near = (r: DOMRect, pad: number): boolean => !layout || (r.bottom > -pad && r.top < vh + pad && r.right > 0 && r.left < vw);

  const walk = (node: Node): void => {
    if (budget <= 0) return;
    if (node.nodeType === 3) {
      const parent = node.parentElement;
      const text = node.textContent ?? '';
      if (parent && text.trim() && near(parent.getBoundingClientRect(), 0)) buffer += text;
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    budget--;
    if (SKIP.has(el.tagName) || el.hasAttribute('data-form-pilot') || !visible(el)) return;
    if (el.tagName === 'IMG') {
      const r = el.getBoundingClientRect();
      if ((!layout || (r.width >= 40 && r.height >= 40)) && near(r, 0)) buffer += ` [image${el.getAttribute('alt') ? `: ${el.getAttribute('alt')}` : ''}] `;
    }
    const block = !INLINE.has(el.tagName);
    const role = kindOf(el);
    let mark = -1;
    if (role) {
      const r = el.getBoundingClientRect();
      if ((!layout || (r.width > 0 && r.height > 0)) && near(r, vh)) {
        flush();
        const e: Elem = { ref: refFor(el), role, name: nameOf(el, role), value: valueOf(el, role), flags: flagsOf(el, role), x: r.left, y: r.top, w: r.width, h: r.height };
        const key = keyOf(role, e.name);
        seen.set(key, (seen.get(key) ?? 0) + 1);
        identity.set(e.ref, `${key}#${seen.get(key)}`);
        if (layout && (r.bottom <= 0 || r.top >= vh)) e.flags.push('off screen');
        elems.push(e);
        lines.push(render(e, scale, dx, dy));
        const html = el as HTMLElement;
        state.push(
          `${e.ref}|${e.name}|${e.value ?? ''}|${e.flags.join()}|${typeof el.className === 'string' ? el.className : ''}|${html.style?.cssText ?? ''}|${Math.round(r.left / 4)},${Math.round(r.top / 4)},${Math.round(r.width / 4)}`,
        );
        if (LEAF.has(role)) return;
        mark = lines.length;
      }
    }
    if (block) flush();
    const before = elems.length;
    const kids = el.shadowRoot ? el.shadowRoot.childNodes : el.tagName === 'SLOT' ? (el as HTMLSlotElement).assignedNodes({ flatten: true }) : el.childNodes;
    for (const kid of kids) walk(kid);
    if (block || mark >= 0) flush();
    // A container with nothing actionable inside is fully described by its own line.
    if (mark >= 0 && elems.length === before) lines.length = mark;
  };
  walk(document.body ?? document.documentElement);
  flush();
  return { lines, elems, state };
}

// ---- public API ----------------------------------------------------------------------------------------------

let lastElems: Elem[] = [];

/** Position of this frame inside the top window, or null when it cannot be known (cross-origin). */
/** Set by the background for frames from another origin, whose position cannot be read from inside. */
let offsetOverride: { x: number; y: number } | null = null;
export function setFrameOffset(o: { x: number; y: number } | null): void {
  offsetOverride = o;
}

export function frameOffset(): { x: number; y: number } | null {
  if (offsetOverride) return offsetOverride;
  let x = 0;
  let y = 0;
  try {
    for (let w: Window = window; w !== w.top; w = w.parent) {
      const frame = w.frameElement;
      if (!frame) return null;
      const r = frame.getBoundingClientRect();
      x += r.left + frame.clientLeft;
      y += r.top + frame.clientTop;
    }
  } catch {
    return null;
  }
  return { x, y };
}

/**
 * Whether elements have appeared that were not there when the screen was last observed (a
 * dropdown opened, a follow-up question was revealed). Compared by role and label, so a framework
 * re-rendering the same content does not count.
 */
export function newElementsSinceObserve(): string[] {
  const before = new Map<string, number>();
  for (const e of lastElems) before.set(keyOf(e.role, e.name), (before.get(keyOf(e.role, e.name)) ?? 0) + 1);
  const known = new Set(lastElems.map((e) => e.ref));
  const added: string[] = [];
  for (const e of scan().elems) {
    // An element that was already there and only changed its label (a box that something was
    // dropped into) is not new.
    if (known.has(e.ref)) continue;
    const k = keyOf(e.role, e.name);
    const left = before.get(k) ?? 0;
    if (left > 0) before.set(k, left - 1);
    else if (e.role !== 'graphic' && e.role !== 'canvas') added.push(`${e.role} "${e.name}"`);
  }
  return added;
}

/** `scale` converts CSS pixels to screenshot pixels, so outline coordinates match the picture. */
export function observe(scale = 1): Observation {
  const off = frameOffset() ?? { x: 0, y: 0 };
  const s = scan(scale, off.x, off.y);
  lastElems = s.elems;
  let outline = s.lines.join('\n');
  if (outline.length > 9000) outline = `${outline.slice(0, 9000)}\n[...cut]`;
  const top = window.top === window;
  return {
    url: location.href.slice(0, 200),
    title: document.title.slice(0, 100),
    // (a frame's own size; the background uses the top frame's)
    width: Math.round((top ? window.innerWidth : window.innerWidth) * scale),
    height: Math.round((top ? window.innerHeight : window.innerHeight) * scale),
    outline,
    count: s.elems.length,
  };
}

/**
 * A fingerprint of everything an action could affect: every element's label, value, state, classes
 * and position, plus the page text with digits removed (so a running countdown does not count as a
 * reaction) and the number of drawn connector lines.
 */
export function signature(): string {
  const s = scan();
  const text = s.lines.filter((l) => !l.startsWith('[')).join('|').replace(/\d+/g, '');
  const drawn = document.querySelectorAll('svg line, svg path, svg polyline').length;
  return `${s.state.join('\n')}#${text}#${drawn}`;
}

/** The text currently visible in the viewport, in reading order (used to give a lone field its context). */
let textCache = { at: 0, cap: 0, text: '' };
export function visibleText(cap = 1200): string {
  if (Date.now() - textCache.at < 300 && textCache.cap === cap) return textCache.text; // many questions, one scan
  textCache = { at: Date.now(), cap, text: readVisibleText(cap) };
  return textCache.text;
}

function readVisibleText(cap: number): string {
  const text = scan()
    .lines.map((l) => (l.startsWith('[') ? l.replace(/^\[\d+\] (\S+) "(.*?)".*$/, '($1: $2)') : l))
    .join('\n');
  return text.length > cap ? `${text.slice(0, cap)}...` : text;
}

// ---- set-of-marks: numbers drawn next to the elements, so a screenshot can be read against the outline ----

let marks: HTMLElement | undefined;

export function hideMarks(): void {
  marks?.remove();
  marks = undefined;
}

/** `base` is added to every number (frames are numbered apart from each other). */
export function showMarks(base = 0): void {
  hideMarks();
  marks = document.createElement('div');
  marks.setAttribute('data-form-pilot', '');
  marks.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none';
  for (const e of lastElems) {
    if (e.y + e.h <= 0 || e.y >= window.innerHeight) continue;
    const tag = document.createElement('span');
    tag.textContent = String(base + e.ref);
    tag.style.cssText =
      `position:absolute;left:${Math.max(0, Math.round(e.x) - 3)}px;top:${Math.max(0, Math.round(e.y) - 7)}px;` +
      'font:bold 10px/12px Arial,sans-serif;color:#000;background:#ffe45c;border:1px solid #000;border-radius:3px;padding:0 2px;opacity:.92';
    marks.append(tag);
  }
  document.documentElement.append(marks);
}
