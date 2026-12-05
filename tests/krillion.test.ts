import { describe, expect, it } from 'vitest';
import { guessText, parseGuesses, type Tried } from '../src/ai/guess-prompt';
import { playKrillion, type KrIo } from '../src/background/krillion';
import { krSend, krState, type KrOutcome, type KrState } from '../src/content/krillion';

/** A fake round: `valid` answers land with the given tier, `fix` maps misspellings to the game's correction. */
function fakeIo(opts: { valid: Record<string, string>; fix?: Record<string, string>; lists: string[][]; tried?: Tried[]; closeAfter?: number }) {
  const sent: string[] = [];
  const asked: Tried[][] = [];
  const store = new Map<string, Tried[]>([['PROMPT 1 OF 7|Name a tea', opts.tried ?? []]]);
  let phase: KrState['phase'] = 'preview';
  let typed = '';
  const io: KrIo = {
    state: async () => {
      const s = { phase, prompt: 'Name a tea', round: 'PROMPT 1 OF 7', value: typed };
      phase = phase === 'preview' ? 'answering' : phase; // the preview ends after the first look
      return s;
    },
    type: async (g) => ((typed = g), true),
    send: async (g): Promise<KrOutcome> => {
      sent.push(g);
      if (opts.closeAfter && sent.length >= opts.closeAfter) return { kind: 'closed' };
      const fixed = opts.fix?.[g];
      if (fixed) return { kind: 'correction', value: fixed };
      const tier = opts.valid[g];
      return tier ? { kind: 'accepted', tier, points: 85, answer: g } : { kind: 'rejected', message: `"${g}": no echo. try again` };
    },
    guess: async (_p, tried) => {
      asked.push(tried.map((t) => ({ ...t })));
      return opts.lists.shift() ?? [];
    },
    recall: async (k) => [...(store.get(k) ?? [])],
    remember: async (k, t) => void store.set(k, [...t]),
    cancelled: () => false,
    progress: () => {},
    sleep: async () => {},
  };
  return { io, sent, asked, store, typed: () => typed };
}

describe('krillion loop', () => {
  it('sends the next guess at once after a rejection, and stops at the first accepted one', async () => {
    const f = fakeIo({ valid: { lapsang: 'Deep Cut' }, lists: [['gyokuro x', 'lapsang', 'green']] });
    const res = await playKrillion(f.io, true);
    expect(f.sent).toEqual(['gyokuro x', 'lapsang']);
    expect(res).toEqual({ state: 'ok', text: '"lapsang": Deep Cut, +85 points' });
    expect(f.store.get('PROMPT 1 OF 7|Name a tea')!.map((t) => t.answer)).toEqual(['gyokuro x', 'lapsang']);
  });

  it('confirms a spelling correction by sending the corrected value', async () => {
    const f = fakeIo({ valid: { Lapsang: 'Rare' }, fix: { lapsng: 'Lapsang' }, lists: [['lapsng', 'green']] });
    await playKrillion(f.io, true);
    expect(f.sent).toEqual(['lapsng', 'Lapsang']);
  });

  it('never repeats a guess tried earlier, and asks for more with the tried list', async () => {
    const f = fakeIo({
      valid: { oolong: 'Schooler' },
      tried: [{ answer: 'Matcha', result: 'no echo' }],
      lists: [['matcha', 'bancha'], ['oolong']],
    });
    const res = await playKrillion(f.io, true);
    expect(f.sent).toEqual(['bancha', 'oolong']);
    expect(f.asked[1].map((t) => t.answer)).toEqual(['Matcha', 'bancha']);
    expect(res?.state).toBe('ok');
  });

  it('reports when the time runs out', async () => {
    const f = fakeIo({ valid: {}, lists: [['a', 'b', 'c']], closeAfter: 3 });
    const res = await playKrillion(f.io, true);
    expect(res?.state).toBe('low');
    expect(res?.text).toMatch(/Time ran out after 2 rejected/);
  });

  it('with the setting off only types the best guess', async () => {
    const f = fakeIo({ valid: {}, lists: [['bancha', 'oolong', 'green']] });
    const res = await playKrillion(f.io, false);
    expect(f.sent).toEqual([]);
    expect(f.typed()).toBe('bancha');
    expect(res?.text).toMatch(/try: oolong, green/);
  });

  it('does nothing more on a prompt that already landed', async () => {
    const f = fakeIo({ valid: {}, lists: [['x']], tried: [{ answer: 'oolong', result: 'accepted' }] });
    const res = await playKrillion(f.io, true);
    expect(f.sent).toEqual([]);
    expect(res?.text).toMatch(/Already landed "oolong"/);
  });
});

describe('guess prompt', () => {
  it('cleans guesses and drops tried ones and duplicates', () => {
    const out = parseGuesses('{"guesses":["\\"Bancha\\"","bancha","Matcha.","  Hojicha  "]}', [{ answer: 'matcha', result: 'no echo' }]);
    expect(out).toEqual(['Bancha', 'Hojicha']);
  });
  it('lists what was tried', () => {
    expect(guessText({ prompt: 'Name a tea', tried: [{ answer: 'green', result: 'no echo' }], count: 5 })).toMatch(/- green -> no echo/);
  });
});

describe('krillion page', () => {
  /** A page with krillion's markup and a game that accepts "oolong", corrects "olong", rejects the rest. */
  function game(): void {
    document.body.innerHTML = `<div class="ds-root" data-phase="answering"><div>PROMPT 2 OF 7</div>
      <div class="ds-card"><div class="prompt">Name a tea</div></div>
      <form><input aria-label="Your answer"><div class="ds-reject"></div><div id="answer-correction" role="status"></div><button type="submit">DIVE</button></form></div>`;
    const form = document.querySelector('form')!;
    const box = form.querySelector('input')!;
    box.addEventListener('input', () => (document.querySelector('.ds-reject')!.textContent = ''));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = box.value.trim();
      setTimeout(() => {
        if (v === 'oolong') {
          (document.querySelector('.ds-root') as HTMLElement).dataset.phase = 'feedback';
          document.body.insertAdjacentHTML('beforeend', '<div class="ds-chip">“OOLONG”</div><div class="ds-landed"><div class="tname">DEEP CUT</div><div class="tpts">+85 PTS</div></div>');
        } else if (v === 'olong') {
          box.value = 'oolong';
          document.getElementById('answer-correction')!.textContent = 'Did you mean oolong? Submit again to confirm.';
        } else document.querySelector('.ds-reject')!.textContent = `"${v}": no echo. try again`;
      }, 50);
    });
  }

  it('reads the state', () => {
    game();
    expect(krState()).toMatchObject({ phase: 'answering', prompt: 'Name a tea', round: 'PROMPT 2 OF 7' });
  });

  it('reports rejections, corrections and a landed answer', async () => {
    game();
    expect(await krSend('green')).toEqual({ kind: 'rejected', message: '"green": no echo. try again' });
    expect(await krSend('olong')).toEqual({ kind: 'correction', value: 'oolong' });
    expect(await krSend('oolong')).toEqual({ kind: 'accepted', tier: 'DEEP CUT', points: 85, answer: 'OOLONG' });
  });
});
