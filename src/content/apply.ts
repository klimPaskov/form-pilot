// Answer mapping: checks the model's answer against the detected question and turns it into
// concrete element interactions.

import type { Answer, ApplyResult, Choice } from '../shared/types';
import { isChecked, markHandled } from './detect';
import { clean, wait } from './dom';
import { click, setListbox, setSelect, setText } from './fill';
import type { Detected } from './types';

const norm = (s: string): string => clean(s).toLowerCase().replace(/[.,;:!?"'()]/g, '');

/** Falls back to matching by text when the model answered with option text instead of numbers. */
function idsByText(options: Choice[], texts: string[]): number[] {
  const out: number[] = [];
  for (const t of texts) {
    const n = norm(t);
    const hit = options.find((o) => norm(o.label) === n) ?? options.find((o) => n && norm(o.label).includes(n));
    if (hit) out.push(hit.id);
  }
  return out;
}

function chosen(d: Detected, a: Answer): number[] {
  const options = d.question.options ?? [];
  let ids = (a.choices ?? []).filter((id) => Number.isInteger(id) && id >= 1 && id <= options.length);
  if (!ids.length && a.texts?.length) ids = idsByText(options, a.texts);
  return [...new Set(ids)];
}

const fail = (message: string): ApplyResult => ({ ok: false, message });

export async function applyAnswer(d: Detected, a: Answer): Promise<ApplyResult> {
  const t = d.target;
  const options = d.question.options ?? [];
  const labels = (ids: number[]): string => ids.map((id) => options[id - 1].label).join('; ');
  let message: string;

  switch (t.t) {
    case 'choice': {
      const ids = chosen(d, a);
      if (!ids.length) return fail('The answer did not match any option');
      const want = new Set(t.multi ? ids : ids.slice(0, 1));
      for (let i = 0; i < t.els.length; i++) {
        const on = want.has(i + 1);
        // Radios only need the chosen one clicked; checkboxes are set to exactly the chosen set.
        if (isChecked(t.els[i]) !== on && (on || t.multi)) {
          click(t.els[i]);
          await wait(40); // let the page re-render between clicks
        }
      }
      // Where the widget exposes its state, confirm the page actually accepted the selection. Some
      // pages update that state a moment after the click, so allow it a little time.
      const stateful = (el: HTMLElement): boolean => el.tagName === 'INPUT' || ['aria-checked', 'aria-pressed', 'aria-selected'].some((a) => el.hasAttribute(a));
      const pending = (): boolean => [...want].some((id) => stateful(t.els[id - 1]) && !isChecked(t.els[id - 1]));
      for (let i = 0; i < 20 && pending(); i++) await wait(80);
      if (pending()) return fail('The page did not accept the selection');
      message = labels([...want]);
      break;
    }
    case 'select':
    case 'listbox': {
      const id = chosen(d, a)[0];
      if (!id) return fail('The answer did not match any option');
      if (t.t === 'select') setSelect(t.el, t.opts[id - 1]);
      else if (!(await setListbox(t.el, t.labels[id - 1]))) return fail('Could not open the dropdown');
      message = labels([id]);
      break;
    }
    case 'grid': {
      const pairs = (a.pairs ?? []).filter((p) => t.rows[p.row - 1]?.[p.option - 1]);
      if (!pairs.length) return fail('The answer did not match the grid');
      for (const p of pairs) {
        const el = t.rows[p.row - 1][p.option - 1];
        if (!isChecked(el)) {
          click(el);
          await wait(40);
        }
      }
      message = `${pairs.length} of ${t.rows.length} rows matched`;
      break;
    }
    case 'text': {
      const texts = (a.texts ?? []).map((s) => s.trim());
      if (!texts.some(Boolean)) return fail('The answer was empty');
      let kept = 0;
      for (let i = 0; i < t.els.length; i++) if (texts[i] && (await setText(t.els[i], texts[i]))) kept++;
      if (!kept) return fail('The field did not accept the text');
      message = texts.slice(0, t.els.length).join(' | ');
      break;
    }
  }
  markHandled(d);
  const rejected = await rejection(d);
  return { ok: true, message: message.length > 160 ? `${message.slice(0, 157)}...` : message, ...(rejected ? { rejected } : {}) };
}

/** The elements an answer went into. */
function fieldsOf(t: Detected['target']): HTMLElement[] {
  switch (t.t) {
    case 'choice':
    case 'text':
      return t.els;
    case 'select':
    case 'listbox':
      return [t.el];
    case 'grid':
      return t.rows.flat();
  }
}

/** Shown at all (error elements are often kept in the page, hidden, until needed). */
const visible = (el: HTMLElement): boolean => {
  for (let e: HTMLElement | null = el; e; e = e.parentElement) {
    if (e.hidden) return false;
    const st = e.ownerDocument.defaultView?.getComputedStyle(e);
    if (st && (st.display === 'none' || st.visibility === 'hidden')) return false;
  }
  return true;
};

/**
 * Whether the page complains about the answer just entered: the browser's own constraint checks
 * (a number field, a pattern, a minimum), or the page's error text (aria-invalid with its error
 * message, or an alert inside the question). Pages validate on input or on leaving the field, so
 * this looks a moment later.
 */
export async function rejection(d: Detected): Promise<string | null> {
  await wait(150);
  const fields = fieldsOf(d.target);
  for (const el of fields) {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const v = el.validity;
      if (v && !v.valid && !v.valueMissing && el.validationMessage) return clean(el.validationMessage).slice(0, 160);
    }
  }
  const doc = d.block.ownerDocument;
  const textOf = (ids: string | null): string =>
    clean(
      (ids ?? '')
        .split(/\s+/)
        .map((id) => (id ? doc.getElementById(id) : null))
        .filter((e): e is HTMLElement => !!e && visible(e))
        .map((e) => e.textContent ?? '')
        .join(' '),
    );
  for (const el of [...fields, d.block as HTMLElement]) {
    if (el.getAttribute?.('aria-invalid') !== 'true') continue;
    const msg = textOf(el.getAttribute('aria-errormessage')) || textOf(el.getAttribute('aria-describedby'));
    if (msg) return msg.slice(0, 160);
  }
  for (const alert of d.block.querySelectorAll<HTMLElement>('[role="alert"], [aria-live="assertive"]')) {
    const msg = clean(alert.textContent ?? '');
    if (msg && visible(alert)) return msg.slice(0, 160);
  }
  if (fields.some((el) => el.getAttribute('aria-invalid') === 'true')) return 'The page marks this answer as invalid';
  return null;
}
