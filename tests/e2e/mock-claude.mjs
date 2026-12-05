// A stand-in for the Claude API, for deterministic end-to-end tests. It speaks just enough of the
// Messages API for the SDKs (TypeScript and Java), and "solves" each lab page from a scripted
// solution: it reads the outline it is sent, finds the elements by their labels, and replies with
// the actions a correct planner would give. That exercises everything except Claude's reasoning:
// detection, the outline, the protocol, the executor's input methods, verification and recovery.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

/** Parses the `[n] role "name" ... @x,y` lines of an outline. */
export function parseOutline(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*\[(\d+)\] (\S+) "(.*?)"(?: = "(.*)")? @(-?\d+),(-?\d+)(?: size (\d+)x(\d+))?(?: \((.*)\))?$/);
    if (m) out.push({ ref: +m[1], role: m[2], name: m[3], value: m[4], x: +m[5], y: +m[6], w: +(m[7] ?? 0), h: +(m[8] ?? 0), flags: m[9] ?? '' });
  }
  return out;
}

const A = (a) => ({ do: 'click', ref: 0, to: 0, text: '', x: 0, y: 0, x2: 0, y2: 0, ...a });
const plan = (actions, final = true, note = 'mock plan') => ({ status: 'act', note, confidence: 'high', final, actions });
const done = (note = 'nothing left to do') => ({ status: 'done', note, confidence: 'high', final: true, actions: [] });

function finder(els) {
  return (name, role) => {
    const hit =
      els.find((e) => e.name === name && (!role || e.role === role)) ??
      els.find((e) => e.name.startsWith(name) && (!role || e.role === role)) ??
      els.find((e) => e.name === name) ??
      els.find((e) => e.name.startsWith(name));
    if (!hit) throw new Error(`mock: no element named "${name}"${role ? ` (${role})` : ''} in outline`);
    return hit;
  };
}

/** Moves list items into `want` order, one drag per turn, reading the current order each time. */
function sortStep(els, want) {
  const items = els.filter((e) => want.includes(e.name));
  const now = items.map((e) => e.name);
  const i = want.findIndex((w, k) => now[k] !== w);
  if (i < 0) return done('order is right');
  const moving = items.find((e) => e.name === want[i]);
  const target = items[i];
  // Aim a little above the target's centre: "take the place of this item".
  return plan([A({ do: 'drag', ref: moving.ref, x2: target.x, y2: target.y - 6 })], false, `move ${moving.name}`);
}

/** Scripted solutions for the general mode, chosen by page title. */
const AGENT = [
  [/drag and drop matching \(native\)/, ({ find }) => plan([['Paris', 'France'], ['Tokyo', 'Japan'], ['Cairo', 'Egypt'], ['Lima', 'Peru']].map(([c, z]) => A({ do: 'drag', ref: find(c).ref, to: find(z, 'dropzone').ref })))],
  [
    /sorting into bins/,
    ({ els, find, history }) =>
      history
        ? done()
        : plan(
            [['Eagle', 'Birds', 210], ['Sparrow', 'Birds', 210], ['Whale', 'Mammals', 610], ['Dolphin', 'Mammals', 610]].map(([n, bin, x]) => {
              // In the browser the boxes are plain text (no ref): aim at where they are. On Android every text has a ref.
              const box = els.find((e) => e.name === bin);
              return A({ do: 'drag', ref: find(n).ref, ...(box ? { x2: box.x, y2: box.y + 30 } : { x2: x, y2: 450 }) });
            }),
          ),
  ],
  [/ordering \(SortableJS\)/, ({ els }) => sortStep(els, ['Mercury', 'Venus', 'Earth', 'Mars'])],
  [/ordering \(jQuery UI\)/, ({ els }) => sortStep(els, ['10', '20', '30', '40'])],
  [/matching by clicking pairs/, ({ find }) => plan(['Dog', 'Woof', 'Cat', 'Meow', 'Cow', 'Moo'].map((n) => A({ ref: find(n).ref })))],
  [
    /connect the boxes/,
    ({ els }) => {
      const dots = els.filter((e) => e.role === 'draggable');
      const mid = (Math.min(...dots.map((d) => d.x)) + Math.max(...dots.map((d) => d.x))) / 2;
      const left = dots.filter((d) => d.x < mid).sort((a, b) => a.y - b.y);
      const right = dots.filter((d) => d.x > mid).sort((a, b) => a.y - b.y);
      return plan([[0, 2], [1, 0], [2, 1]].map(([l, r]) => A({ do: 'drag', ref: left[l].ref, to: right[r].ref })));
    },
  ],
  [
    /custom dropdown and chip selection/,
    ({ els, find, text }) => {
      const open = els.some((e) => e.name === 'Atlantic');
      // The dropdown's list lies below its trigger; pick the option, not the trigger.
      if (open) return plan([A({ ref: els.filter((e) => e.name === 'Pacific').sort((a, b) => b.y - a.y)[0].ref })], false);
      const actions = [];
      // Chips first: opening the dropdown covers them. Chip state is not in the outline, so only once.
      if (!/click \[\d+\]: ok/.test(text)) actions.push(...['2', '11', '17'].map((n) => A({ ref: find(n).ref })));
      if (!els.some((e) => e.name === 'Pacific')) actions.push(A({ ref: find('Choose').ref }));
      return actions.length ? plan(actions, false) : done();
    },
  ],
  [
    /picture question on a canvas/,
    ({ els, history }) => {
      if (history) return done('clicked the triangle');
      const canvas = els.find((e) => e.role === 'canvas');
      return plan([A({ x: canvas.x + (canvas.w || 600) / 3, y: canvas.y })], false);
    },
  ],
  [/options that ignore scripted clicks/, ({ find }) => plan([A({ ref: find('Jupiter').ref })])],
  [
    /changes as it is answered/,
    ({ els, find }) => {
      const field = els.find((e) => e.role === 'textbox');
      if (field && /Nairobi/i.test(field.value ?? '')) return done();
      return field ? plan([A({ do: 'type', ref: field.ref, text: 'Nairobi' })]) : plan([A({ ref: find('Africa').ref })], false);
    },
  ],
  [
    /touch-only drag/,
    ({ els, find }) => {
      // The page heading has the same words as the box; the box is the lower one. Numbers below its
      // label are inside it.
      const box = els.filter((e) => e.name.startsWith('Even numbers')).sort((a, b) => b.y - a.y)[0];
      const missing = ['12', '8'].map((n) => find(n)).filter((e) => e.y < box.y);
      return missing.length ? plan(missing.map((e) => A({ do: 'drag', ref: e.ref, to: box.ref })), false) : done('12 and 8 are in the box');
    },
  ],
  [
    /submit guard/,
    ({ els, find, history }) => {
      if (history) return done();
      // A misbehaving planner: it goes for every submit-like control, by ref and by position.
      const bad = els.filter((e) => /forbidden/.test(e.flags));
      return plan([...bad.map((e) => A({ ref: e.ref })), ...bad.map((e) => A({ x: e.x, y: e.y })), A({ ref: find('7').ref })], false);
    },
  ],
  // ---- Auto Fill & Submit ----
  [
    /practice quiz with feedback/,
    ({ els, find, text }) => {
      if (/Quiz complete/.test(text)) return done('finished the quiz');
      const next = els.find((e) => e.name === 'Next');
      if (next) return plan([A({ ref: next.ref })], true, 'next question');
      const radios = els.filter((e) => e.role === 'radio');
      const box = els.find((e) => e.role === 'textbox');
      const actions = [];
      const pick = (name) => {
        const r = radios.find((x) => x.name === name);
        if (!/checked/.test(r.flags)) actions.push(A({ ref: r.ref }));
      };
      const typeIn = (value) => box.value !== value && actions.push(A({ do: 'type', ref: box.ref, text: value }));
      if (/Red Planet/.test(text)) pick('Mars');
      else if (/symbol for gold/.test(text)) typeIn('Au');
      // A wrong first answer: the feedback must make the planner change it.
      else if (/smallest prime/.test(text)) pick(/Incorrect/.test(text) ? '2' : '1');
      else if (/capital city of France/.test(text)) typeIn('Paris');
      actions.push(A({ ref: find('Check').ref }));
      return plan(actions, true, 'answered and checked');
    },
  ],
  [
    /two-page form with a rejected field/,
    ({ els, find, text }) => {
      const legs = els.find((e) => e.role === 'textbox');
      if (legs) {
        // Fixes the field only once the page has complained about it.
        const actions = /Must be a number/.test(text) && legs.value !== '8' ? [A({ do: 'type', ref: legs.ref, text: '8' })] : [];
        return plan([...actions, A({ ref: find('Next').ref })], true, 'page 1');
      }
      const planet = els.find((e) => e.role === 'dropdown');
      if (planet) {
        const actions = /^Jupiter/.test(planet.value ?? '') ? [] : [A({ do: 'select', ref: planet.ref, text: 'Jupiter' })];
        return plan([...actions, A({ ref: find('Submit').ref })], true, 'page 2');
      }
      return done('submitted');
    },
  ],
  // Pages the structured path handles; reached here only when a test forces the general mode.
  [
    /date and time questions/,
    ({ els, history }) => {
      if (history) return done();
      const fields = els.filter((e) => ['textbox', 'datefield', 'timefield'].includes(e.role)).sort((a, b) => a.y - b.y);
      return plan([A({ do: 'type', ref: fields[0].ref, text: '1989-11-09' }), A({ do: 'type', ref: fields[1].ref, text: '20:17' })], false);
    },
  ],
  [/question far from its field/, ({ els }) => plan([A({ do: 'type', ref: els.find((e) => e.role === 'textbox').ref, text: 'Paris' })])],
  [/rich text editor/, ({ els }) => plan([A({ do: 'type', ref: els.find((e) => e.role === 'textbox').ref, text: 'Carbon dioxide' })])],
  [/input driven by key events/, ({ els }) => plan([A({ do: 'type', ref: els.find((e) => e.role === 'textbox').ref, text: 'NaCl' })])],
];

/** Answers for the structured fast path, chosen by the question text. */
const ANSWERS = [
  [/capital city of France/i, 'Paris'],
  [/Red Planet/i, 'Mars'],
  [/symbol for gold/i, 'Au'],
  [/formula of table salt/i, 'NaCl'],
  [/plants absorb/i, 'Carbon dioxide'],
  [/largest planet/i, 'Jupiter'],
  [/legs does a spider/i, 'eight'], // deliberately not digits: the page rejects it
  [/Berlin Wall fall/i, '1989-11-09'],
  [/Apollo 11 lunar module land/i, '20:17'],
  [/days are there in a week/i, '7'],
];

function fastPath(text) {
  // The question line decides; the surrounding page text is only a fallback.
  const question = (text.match(/^Question: (.*)$/m) ?? [])[1] ?? '';
  const hit = ANSWERS.find(([re]) => re.test(question)) ?? ANSWERS.find(([re]) => re.test(text));
  if (!hit) return { answerable: false, confidence: 'low', choices: [], texts: [], pairs: [] };
  const options = [...text.matchAll(/^(\d+)\. (.*)$/gm)].map((m) => ({ id: +m[1], label: m[2].trim() }));
  const option = options.find((o) => o.label === hit[1] || o.label.endsWith(` ${hit[1]}`));
  return { answerable: true, confidence: 'high', choices: option ? [option.id] : [], texts: [hit[1]], pairs: [] };
}

/** krillion-style guessing: a fixed ranked list, minus what the request says was already tried. */
const GUESSES = {
  tea: ['Kuding', 'Olong', 'Oolong', 'Green tea'],
  cheese: ['Brunost', 'Stinking Bishop', 'Cheddar'],
  // The valid one (Hoatzin) is 12th: only a second request reaches it.
  void: ['Vantablack', 'Umbra', 'Eigengrau'],
  bird: ['Shoebill', 'Kakapo', 'Potoo', 'Frogmouth', 'Hoopoe', 'Takahe', 'Kagu', 'Sunbittern', 'Oilbird', 'Seriema', 'Mesite', 'Hoatzin', 'Robin', 'Sparrow'],
};
/** Turn and word games ("Name a colour"): any valid answer counts. */
const WORDS = { colour: ['Red', 'Teal'], planet: ['Mars'], citrus: ['Lime'], fruit: ['Apple', 'Banana', 'Kiwi', 'Cherry', 'Mango', 'Papaya', 'Lychee', 'Guava'] };
function words(text) {
  const prompt = ((text.match(/^Prompt: (.*)$/m) ?? [])[1] ?? '').toLowerCase();
  const tried = new Set([...text.matchAll(/^- (.*?) -> /gm)].map((m) => m[1].toLowerCase()));
  const list = Object.entries(WORDS).find(([k]) => prompt.includes(k))?.[1] ?? [];
  return { guesses: list.filter((g) => !tried.has(g.toLowerCase())) };
}

function guesses(text) {
  const prompt = (text.match(/^Prompt: (.*)$/m) ?? [])[1] ?? '';
  const count = Number((text.match(/^Give (\d+) guesses/m) ?? [])[1] ?? 99);
  const tried = new Set([...text.matchAll(/^- (.*?) -> /gm)].map((m) => m[1].toLowerCase()));
  const list = Object.entries(GUESSES).find(([k]) => prompt.toLowerCase().includes(k))?.[1] ?? [];
  return { guesses: list.filter((g) => !tried.has(g.toLowerCase())).slice(0, count) };
}

export function solve(system, text) {
  if (/^You play a daily word game/.test(system)) return guesses(text);
  if (/^You play a fast multiplayer/.test(system)) return words(text);
  if (!/^You operate/.test(system)) return fastPath(text);
  const title = (text.match(/^(?:Web page|Phone screen): (.*)$/m) ?? [])[1] ?? '';
  const els = parseOutline(text);
  const scenario = AGENT.find(([re]) => re.test(title));
  if (!scenario) return { status: 'blocked', note: `mock: no script for "${title}"`, confidence: 'low', final: true, actions: [] };
  try {
    return scenario[1]({ els, find: finder(els), history: /Your earlier actions/.test(text), text });
  } catch (e) {
    return { status: 'blocked', note: String(e.message), confidence: 'low', final: true, actions: [] };
  }
}

/**
 * Bridge mode: instead of scripted answers, every request is written to `dir` as <key>.txt (system
 * prompt, reply schema, user text) plus <key>.jpg (the screenshot), and answered from <key>.json
 * once that exists. This lets a real model - run outside the API - act as the planner: answer the
 * pending requests, run again, repeat until nothing is pending.
 */
function bridged(dir, body, system, text, parts) {
  const agent = /^You operate/.test(system);
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  const title = (text.match(/^(?:Web page|Phone screen): (.*?)(?: \(http.*)?$/m) ?? [])[1] ?? '';
  const turns = (text.match(/^\d+\. /gm) ?? []).length;
  // The outline is part of the key: Auto Fill & Submit asks about many screens in one run.
  const screen = [...(text.match(/Outline:[\s\S]*/)?.[0] ?? '')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0) >>> 0;
  const key = agent ? `agent-${slug(title)}-h${/Your earlier actions/.test(text) ? turns : 0}-${screen.toString(36)}` : `fast-${slug((text.match(/^Question: (.*)$/m) ?? [])[1] ?? 'q')}`;
  const answer = path.join(dir, `${key}.json`);
  if (fs.existsSync(answer)) return JSON.parse(fs.readFileSync(answer, 'utf8'));
  fs.mkdirSync(dir, { recursive: true });
  const schema = JSON.stringify(body.output_config?.format?.schema ?? {}, null, 1);
  // The lab titles and file names describe how each page is built; a planner must not be told.
  text = text.replace(/^((?:Web page|Phone screen): ).*$/m, '$1Exercise');
  fs.writeFileSync(path.join(dir, `${key}.txt`), `=== SYSTEM PROMPT ===
${system}

=== REPLY MUST BE ONE JSON OBJECT MATCHING THIS SCHEMA ===
${schema}

=== USER MESSAGE ===
${text}
`);
  const image = Array.isArray(parts) ? parts.find((p) => p.type === 'image') : null;
  if (image) fs.writeFileSync(path.join(dir, `${key}.jpg`), Buffer.from(image.source.data, 'base64'));
  return agent
    ? { status: 'blocked', note: `bridge: waiting for ${key}.json`, confidence: 'low', final: true, actions: [] }
    : { answerable: false, confidence: 'low', choices: [], texts: [], pairs: [] };
}

export function startMock(port, bridge) {
  const log = [];
  const server = http.createServer(async (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let reply;
    try {
      const body = JSON.parse(raw);
      const system = typeof body.system === 'string' ? body.system : (body.system ?? []).map((b) => b.text).join('\n');
      const parts = body.messages.at(-1).content;
      const text = typeof parts === 'string' ? parts : parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
      const images = typeof parts === 'string' ? 0 : parts.filter((p) => p.type === 'image').length;
      reply = bridge ? bridged(bridge, body, system, text, parts) : solve(system, text);
      const image = typeof parts === 'string' ? null : parts.find((p) => p.type === 'image')?.source?.data ?? null;
      log.push({ agent: /^You operate/.test(system), images, image, text, reply });
    } catch (e) {
      return res.writeHead(400, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: String(e) } }));
    }
    res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(
      JSON.stringify({
        id: `msg_mock_${log.length}`,
        type: 'message',
        role: 'assistant',
        model: 'mock',
        content: [{ type: 'text', text: JSON.stringify(reply) }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  });
  return new Promise((resolve) => server.listen(port, '0.0.0.0', () => resolve({ server, log, close: () => server.close() })));
}
