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

  it('with the setting off asks only for the guesses it shows', async () => {
    const f = fakeIo({ valid: {}, lists: [['bancha']] });
    const counts: number[] = [];
    const guess = f.io.guess;
    f.io.guess = (p, t, n) => (counts.push(n), guess(p, t, n));
    await playKrillion(f.io, false);
    expect(counts).toEqual([5]);
  });

  it('never resends a guess that went out without a verdict, but retries one that never left', async () => {
    const f = fakeIo({ valid: { oolong: 'Rare' }, lists: [['bancha', 'kuding', 'oolong']] });
    const send = f.io.send;
    let calls = 0;
    f.io.send = async (g) => {
      calls++;
      if (calls === 1) return { kind: 'stuck', notSent: true }; // game busy: bancha did not leave
      if (g === 'kuding') return f.sent.push(g), { kind: 'stuck', notSent: false }; // left, no verdict seen
      return send(g);
    };
    await playKrillion(f.io, true);
    expect(f.sent).toEqual(['bancha', 'kuding', 'oolong']);
  });

  it('keeps going past the first list until the round closes, fetching more in time', async () => {
    const f = fakeIo({ valid: {}, lists: [['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h']], closeAfter: 8 });
    const res = await playKrillion(f.io, true);
    expect(f.sent).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    expect(res?.text).toMatch(/Time ran out/);
    // The second request already knew the queued guesses, so it could not suggest them again.
    expect(f.asked[1].map((t) => t.answer)).toContain('c');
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
  /**
   * krillion's markup and send cycle (from its code): the game keeps its own copy of the box, sends
   * that copy, shows "…" on DIVE while sending, and ignores typing and DIVE meanwhile. Accepts
   * "oolong", corrects "olong", rejects the rest. `sent` lists what actually reached the "server".
   */
  function game(latency = 120): { sent: string[] } {
    document.body.innerHTML = `<div class="ds-root" data-phase="answering"><div>PROMPT 2 OF 7</div>
      <div class="ds-card"><div class="prompt">Name a tea</div></div>
      <div id="answer-correction" role="status"></div><div class="ds-reject"></div>
      <form><input aria-label="Your answer"><button type="submit" class="ds-dive-btn" disabled>DIVE</button></form></div>`;
    const form = document.querySelector('form')!;
    const box = form.querySelector('input')!;
    const btn = form.querySelector('button')!;
    const reject = document.querySelector('.ds-reject')!;
    const corr = document.getElementById('answer-correction')!;
    let state = '';
    let busy = false;
    const sent: string[] = [];
    const render = (): void => {
      box.value = state;
      btn.disabled = !state.trim() || busy;
      btn.textContent = busy ? '…' : 'DIVE';
    };
    box.addEventListener('input', () => {
      if (!busy) {
        state = box.value;
        reject.textContent = corr.textContent = '';
      }
      render(); // a controlled input: an ignored edit snaps back
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = state.trim();
      if (!v || busy) return;
      busy = true;
      sent.push(v);
      reject.textContent = corr.textContent = '';
      render();
      setTimeout(() => {
        busy = false;
        if (v === 'oolong') {
          (document.querySelector('.ds-root') as HTMLElement).dataset.phase = 'feedback';
          document.body.insertAdjacentHTML('beforeend', '<div class="ds-chip">“OOLONG”</div><div class="ds-landed"><div class="tname">DEEP CUT</div><div class="tpts">+85 PTS</div></div>');
        } else if (v === 'olong') {
          state = 'oolong';
          corr.textContent = 'Did you mean oolong? Submit again to confirm.';
        } else reject.textContent = `"${v}": no echo. try again`;
        render();
      }, latency);
    });
    return { sent };
  }

  it('reads the state', () => {
    game();
    expect(krState()).toMatchObject({ phase: 'answering', prompt: 'Name a tea', round: 'PROMPT 2 OF 7' });
  });

  it('reports rejections, corrections and a landed answer', async () => {
    const g = game();
    expect(await krSend('green')).toEqual({ kind: 'rejected', message: '"green": no echo. try again' });
    expect(await krSend('olong')).toEqual({ kind: 'correction', value: 'oolong' });
    expect(await krSend('oolong')).toEqual({ kind: 'accepted', tier: 'DEEP CUT', points: 85, answer: 'OOLONG' });
    expect(g.sent).toEqual(['green', 'olong', 'oolong']);
  });

  it('waits for a send in flight to finish before typing the next guess', async () => {
    const g = game(400);
    // A guess is already on its way (sent by hand, or by an earlier run).
    const box = document.querySelector('input')!;
    box.value = 'matcha';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('form')!.requestSubmit();
    expect(document.querySelector('button')!.textContent).toBe('…');
    expect(await krSend('green')).toEqual({ kind: 'rejected', message: '"green": no echo. try again' });
    expect(g.sent).toEqual(['matcha', 'green']); // not "matcha" twice
  });

  it('two rejections with the same wording are told apart', async () => {
    const g = game();
    expect((await krSend('kuding')).kind).toBe('rejected');
    expect(await krSend('bancha')).toEqual({ kind: 'rejected', message: '"bancha": no echo. try again' });
    expect(g.sent).toEqual(['kuding', 'bancha']);
  });
});
