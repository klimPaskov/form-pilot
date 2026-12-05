import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePlan, planText, PLAN_SCHEMA } from '../src/ai/agent-prompt';
import { MAX_STEPS, agentSummary, runAgent, type AgentIO } from '../src/background/agent';
import { perform, typeInto } from '../src/content/act';
import { detectCurrent } from '../src/content/detect';
import { deepQuery, elementOf, isForbidden, observe } from '../src/content/snapshot';
import { NO_ACTION, type ActResult, type Action, type Observation, type Plan } from '../src/shared/agent';
// @ts-expect-error plain JS module shared with the browser tests
import { parseOutline, solve } from './e2e/mock-claude.mjs';

const act = (a: Partial<Action>): Action => ({ ...NO_ACTION, do: 'click', ...a });
const plan = (p: Partial<Plan>): Plan => ({ status: 'act', note: '', confidence: 'high', final: false, actions: [], ...p });
const obs = (count = 3): Observation => ({ url: 'u', title: 't', width: 100, height: 100, outline: '[1] button "A" @1,1', count });
const ok: ActResult = { ok: true, changed: true, method: 'pointer', detail: '' };

function fakeIO(results: ActResult[], extra: Partial<AgentIO> = {}): AgentIO & { performed: Action[]; trustedCalls: number; finished: number } {
  const io: AgentIO & { performed: Action[]; trustedCalls: number; finished: number } = {
    performed: [] as Action[],
    trustedCalls: 0,
    finished: 0,
    observe: async () => obs(),
    shot: async () => null,
    unmark: async () => {},
    perform: async (a: Action) => {
      io.performed.push(a);
      return results[io.performed.length - 1] ?? ok;
    },
    trusted: async () => {
      io.trustedCalls++;
    },
    changed: async () => true,
    finish: async () => {
      io.finished++;
    },
    ...extra,
  };
  return io;
}
const opts = (plans: Plan[], more = {}) => {
  let i = 0;
  const seen: string[][] = [];
  return {
    seen,
    plan: async (input: { history: string[] }) => {
      seen.push([...input.history]);
      return plans[Math.min(i++, plans.length - 1)];
    },
    cancelled: () => false,
    progress: () => {},
    allowTrusted: true,
    useScreenshots: false,
    ...more,
  };
};

beforeEach(() => void (document.body.innerHTML = ''));

describe('planner protocol', () => {
  it('parses a plan, tolerating prose and missing fields', () => {
    const p = parsePlan('Here you go: {"status":"act","final":true,"actions":[{"do":"drag","ref":3,"to":7},{"do":"fly"}]}');
    expect(p).toEqual({ status: 'act', note: '', confidence: 'medium', final: true, actions: [act({ do: 'drag', ref: 3, to: 7 })] });
    expect(parsePlan('{"actions":[]}').status).toBe('done');
    expect(() => parsePlan('no json here')).toThrow();
  });

  it('keeps the schema strict and the request compact', () => {
    const action = (PLAN_SCHEMA as any).properties.actions.items;
    expect(action.additionalProperties).toBe(false);
    expect(action.required).toHaveLength(Object.keys(action.properties).length);
    const text = planText({ surface: 'web page', title: 'Quiz', url: 'http://x', width: 800, height: 600, outline: '[1] button "A" @1,1', history: ['click [1]: ok (pointer)'], hasImage: true });
    expect(text).toContain('Web page: Quiz');
    expect(text).toContain('1. click [1]: ok (pointer)');
  });

  it('the scripted planner used by the browser tests reads outlines the page module writes', () => {
    document.body.innerHTML = `<p>Drag each capital onto its country.</p><div draggable="true">Paris</div><div class="dropzone">France</div>`;
    const els = parseOutline(observe().outline);
    expect(els.map((e: any) => [e.role, e.name])).toEqual([['draggable', 'Paris'], ['dropzone', 'France']]);
    expect(solve('You operate a quiz', 'Web page: nothing known').status).toBe('blocked');
  });
});

describe('observe -> plan -> act -> verify loop', () => {
  it('finishes in one model call when a final plan fully takes effect', async () => {
    const io = fakeIO([]);
    const o = opts([plan({ final: true, note: 'Matched all four', actions: [act({ ref: 1 }), act({ ref: 2 })] })]);
    const r = await runAgent(io, o);
    expect(r).toMatchObject({ done: true, acted: 2, failed: 0, steps: 1 });
    expect(o.seen).toHaveLength(1);
    expect(io.finished).toBe(1);
    expect(agentSummary(r, false)).toBe('Matched all four');
  });

  it('looks again when an action had no effect, telling the planner what happened', async () => {
    const io = fakeIO([{ ok: true, changed: false, method: 'pointer', detail: 'the page did not react' }]);
    const o = opts([plan({ final: true, actions: [act({ ref: 1 })] }), plan({ status: 'done', note: 'ok' })]);
    const r = await runAgent(io, o);
    expect(o.seen[1][0]).toMatch(/click \[1\]: no change/);
    expect(r.failed).toBe(1);
    expect(r.done).toBe(true);
  });

  it('escalates to real input when synthetic input is ignored, and reports it', async () => {
    const io = fakeIO([{ ok: true, changed: false, method: 'none', detail: 'x', trusted: { kind: 'click', x: 5, y: 5 } }]);
    const o = opts([plan({ final: true, actions: [act({ ref: 1 })] })]);
    const r = await runAgent(io, o);
    expect(io.trustedCalls).toBe(1);
    expect(r).toMatchObject({ done: true, acted: 1 });
  });

  it('does not use real input when that is switched off', async () => {
    const io = fakeIO([{ ok: true, changed: false, method: 'none', detail: 'x', trusted: { kind: 'click', x: 5, y: 5 } }]);
    await runAgent(io, opts([plan({ final: true, actions: [act({ ref: 1 })] }), plan({ status: 'done' })], { allowTrusted: false }));
    expect(io.trustedCalls).toBe(0);
  });

  it('survives real input being unavailable', async () => {
    const io = fakeIO([{ ok: true, changed: false, method: 'none', detail: 'x', trusted: { kind: 'click', x: 5, y: 5 } }], {
      trusted: async () => {
        throw new Error('Cannot attach');
      },
    });
    const o = opts([plan({ actions: [act({ ref: 1 })] }), plan({ status: 'blocked', note: 'cannot click it' })]);
    const r = await runAgent(io, o);
    expect(o.seen[1][0]).toMatch(/real input unavailable/);
    expect(r.blocked).toBe(true);
  });

  it('stops after the step budget and says it could not confirm', async () => {
    const io = fakeIO([]);
    const r = await runAgent(io, opts([plan({ actions: [act({ ref: 1 })] })]));
    expect(r.steps).toBe(MAX_STEPS);
    expect(r.done).toBe(false);
    expect(agentSummary(r, false)).toMatch(/Could not confirm/);
  });

  it('stops when cancelled and always cleans up', async () => {
    const io = fakeIO([]);
    let cancelled = false;
    const o = opts([plan({ actions: [act({ ref: 1 }), act({ ref: 2 }), act({ ref: 3 })] })], { cancelled: () => cancelled });
    io.perform = vi.fn(async () => {
      cancelled = true;
      return ok;
    });
    const r = await runAgent(io, o);
    expect(io.perform).toHaveBeenCalledTimes(1);
    expect(io.finished).toBe(1);
    expect(agentSummary(r, true)).toMatch(/Stopped by you/);
  });
});

describe('snapshot', () => {
  it('lists actionable elements in reading order with labels, values and state', () => {
    document.body.innerHTML = `<h1>Quiz</h1><p>Pick one.</p>
      <label><input type="radio" name="a" checked> Paris</label><label><input type="radio" name="a"> Rome</label>
      <label for="t">City</label><input id="t" value="Oslo">
      <select aria-label="Size"><option>S</option><option selected>M</option></select>
      <div role="button" aria-pressed="true">Bold</div><a href="/elsewhere">A real link</a>`;
    const lines = observe().outline.split('\n');
    expect(lines.slice(0, 2)).toEqual(['Quiz', 'Pick one.']);
    expect(lines.filter((l) => l.startsWith('[')).map((l) => l.replace(/^\[\d+\] /, '').replace(/ @.*?(?= \(|$)/, ''))).toEqual([
      'radio "Paris" (checked)',
      'radio "Rome"',
      'textbox "City" = "Oslo"',
      'dropdown "Size" = "M" options: "S | M"',
      'button "Bold" (checked)',
    ]);
    expect(observe().outline).toContain('A real link'); // navigation links stay plain text
  });

  it('keeps refs stable and sees inside shadow roots', () => {
    document.body.innerHTML = `<button id="a">One</button><div id="host"></div>`;
    document.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML = `<button>Inside</button>`;
    const first = parseOutline(observe().outline);
    document.getElementById('a')!.insertAdjacentHTML('beforebegin', '<button>New</button>');
    const second = parseOutline(observe().outline);
    expect(first.map((e: any) => e.name)).toEqual(['One', 'Inside']);
    expect(second.find((e: any) => e.name === 'One').ref).toBe(first[0].ref);
    expect(elementOf(first[1].ref)?.textContent).toBe('Inside');
    expect(deepQuery(document, 'button')).toHaveLength(3);
  });

  it('flags everything that submits, grades or leaves', () => {
    document.body.innerHTML = `<form><button>A. Paris</button><input type="submit" value="Go"></form>
      <button>Submit</button><button>Check answers</button><button>Next</button><div role="button">Finish quiz</div><button type="button">Paris</button><button>Nexus</button>`;
    const verdict = [...document.querySelectorAll('button,input,[role=button]')].map((el) => isForbidden(el));
    // Inside a form an untyped <button> is a submit button, so even the first one is off limits.
    expect(verdict).toEqual([true, true, true, true, true, true, false, false]);
  });
});

describe('executor', () => {
  const click = (ref: number) => perform(act({ ref }));
  const refOf = (name: string): number => parseOutline(observe().outline).find((e: any) => e.name === name).ref;

  it('refuses submit-like controls by ref, and never fires them', async () => {
    document.body.innerHTML = `<button id="s">Submit</button><button id="o" type="button">Paris</button>`;
    const submit = vi.fn();
    document.getElementById('s')!.addEventListener('click', submit);
    const r = await click(refOf('Submit'));
    expect(r.ok).toBe(false);
    expect(submit).not.toHaveBeenCalled();
    expect((await perform(act({ do: 'key', text: 'Enter' }))).ok).toBe(false);
  });

  it('clicks a custom option and notices the page reacting', async () => {
    document.body.innerHTML = `<div role="button" aria-pressed="false">Mars</div>`;
    const el = document.querySelector('div')!;
    el.addEventListener('click', () => el.setAttribute('aria-pressed', 'true'));
    expect(await click(refOf('Mars'))).toMatchObject({ ok: true, changed: true });
  });

  it('reports a click the page ignored instead of claiming success', async () => {
    document.body.innerHTML = `<div role="button">Dead</div>`;
    expect(await click(refOf('Dead'))).toMatchObject({ ok: true, changed: false });
  });

  it('types into a field that only keeps what arrives as key events', async () => {
    document.body.innerHTML = `<input id="k">`;
    const input = document.getElementById('k') as HTMLInputElement;
    let state = '';
    input.addEventListener('keydown', (e) => (state += e.key.length === 1 ? e.key : ''));
    input.addEventListener('input', () => (input.value = state));
    expect(await typeInto(input, 'NaCl')).toBe('key events');
    expect(input.value).toBe('NaCl');
  });

  it('says so when a field keeps nothing', async () => {
    document.body.innerHTML = `<input id="k">`;
    const input = document.getElementById('k') as HTMLInputElement;
    input.addEventListener('input', () => (input.value = ''));
    expect(await typeInto(input, 'abc')).toBeNull();
  });

  it('selects a native dropdown option by its text', async () => {
    document.body.innerHTML = `<select aria-label="Ocean"><option value="">Choose</option><option value="p">Pacific</option></select>`;
    const r = await perform(act({ do: 'select', ref: refOf('Ocean'), text: 'pacific' }));
    expect(r.changed).toBe(true);
    expect(document.querySelector('select')!.value).toBe('p');
  });

  it('drags with native drag-and-drop events when the element is draggable', async () => {
    if (typeof DragEvent === 'undefined' || typeof DataTransfer === 'undefined') return; // not in this DOM implementation
    document.body.innerHTML = `<div draggable="true" id="c">Paris</div><div class="dropzone" id="z">France</div>`;
    const zone = document.getElementById('z')!;
    zone.addEventListener('drop', () => zone.append(document.getElementById('c')!));
    const r = await perform(act({ do: 'drag', ref: refOf('Paris'), to: refOf('France') }));
    expect(r).toMatchObject({ changed: true, method: 'drag and drop events' });
  });
});

describe('fast path: finding the question for a field that says little', () => {
  it('prefers the text before the field over a label that only says "Answer"', () => {
    document.body.innerHTML = `<p>What is the chemical symbol for gold?</p><input aria-label="Your answer">`;
    expect(detectCurrent(document, undefined)!.d.question.prompt).toBe('What is the chemical symbol for gold?');
  });

  it('falls back to the label when nothing else is there', () => {
    document.body.innerHTML = `<input aria-label="Your answer">`;
    expect(detectCurrent(document, undefined)!.d.question.prompt).toBe('Your answer');
  });

  it('reads the question from outside a web component', () => {
    document.body.innerHTML = `<p>Largest planet?</p><x-field></x-field>`;
    document.querySelector('x-field')!.attachShadow({ mode: 'open' }).innerHTML = `<input aria-label="Answer">`;
    expect(detectCurrent(document, undefined)!.d.question.prompt).toBe('Largest planet?');
  });
});
