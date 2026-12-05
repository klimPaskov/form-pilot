// Page-side pieces of the autonomous modes, in jsdom: what the page says about itself, the submit
// policy of the executor, Puffer Party's reader and gate, and the answer-box driver.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { perform } from '../src/content/act';
import { partySend, partyState } from '../src/content/party';
import { qbSend, qbState } from '../src/content/quickbox';
import { isForbidden, observe, setSubmitAllowed } from '../src/content/snapshot';
import { pageState } from '../src/content/state';
import { playParty, type PartyIo } from '../src/background/party';
import { playQuickBox, type QbIo } from '../src/background/quickbox';
import type { PartyState } from '../src/content/party';
import type { QbOutcome, QbState } from '../src/content/quickbox';
import { NO_ACTION } from '../src/shared/agent';

beforeEach(() => {
  document.body.innerHTML = '';
  setSubmitAllowed(false);
});

describe('pageState', () => {
  it('reads feedback without counting it as a new screen', () => {
    document.body.innerHTML = '<h2>Question 1</h2><p>2 + 2 = ?</p><input aria-label="Answer"><div class="feedback"></div>';
    const before = pageState();
    document.querySelector('.feedback')!.textContent = 'Incorrect - try again';
    const after = pageState();
    expect(after.feedback).toBe('incorrect');
    expect(after.key).toBe(before.key);
    document.querySelector('.feedback')!.textContent = 'Correct!';
    expect(pageState().feedback).toBe('correct');
  });

  it('sees rejected fields, network errors, loading and the end', () => {
    document.body.innerHTML =
      '<input aria-invalid="true" aria-describedby="e"><span id="e">Must be a number</span><div role="alert">Network error, please try again later</div><div class="spinner"></div>';
    const s = pageState();
    expect(s.invalid).toEqual(['Must be a number']);
    expect(s.network).toMatch(/Network error/);
    expect(s.busy).toBe(true);
    document.body.innerHTML = '<h1>Quiz complete!</h1><p>You scored 4/4</p>';
    const end = pageState();
    expect(end.completed).toBe(true);
    expect(end.open).toBe(0);
  });

  it('does not take a quiz progress bar for loading', () => {
    document.body.innerHTML = '<div role="progressbar" aria-valuenow="2" aria-valuemax="5"></div><p>Q</p>';
    expect(pageState().busy).toBe(false);
  });
});

describe('submit policy', () => {
  it('refuses submit controls unless the run may submit, and destructive ones always', async () => {
    document.body.innerHTML = '<button>Check</button><button>Delete account</button><button>Pay now</button><button>Paris</button>';
    const [check, del, pay, paris] = [...document.querySelectorAll('button')];
    expect(isForbidden(check)).toBe(true);
    expect(isForbidden(paris)).toBe(false);
    setSubmitAllowed(true);
    expect(isForbidden(check)).toBe(false);
    expect(isForbidden(del)).toBe(true);
    expect(isForbidden(pay)).toBe(true);
    const out = observe().outline;
    expect(out).toMatch(/"Check".*\(submit\)/);
    expect(out).toMatch(/"Delete account".*\(forbidden\)/);
  });

  it('marks a pressed submit control, and allows Enter only when submitting', async () => {
    document.body.innerHTML = '<button id="b">Submit</button><input id="i">';
    document.getElementById('b')!.addEventListener('click', () => (document.body.dataset.sent = '1'));
    observe();
    const ref = (sel: string): number => Number(observe().outline.split('\n').find((l) => l.includes(sel))!.match(/^\[(\d+)\]/)![1]);
    const b = ref('"Submit"');
    expect((await perform({ ...NO_ACTION, do: 'click', ref: b })).ok).toBe(false);
    expect((await perform({ ...NO_ACTION, do: 'key', text: 'Enter' })).ok).toBe(false);
    setSubmitAllowed(true);
    const r = await perform({ ...NO_ACTION, do: 'click', ref: b });
    expect(r.submitted).toBe(true);
    expect(document.body.dataset.sent).toBe('1');
  });
});

/** A small Puffer Party table in the game's own markup. */
function table(opts: { mine?: boolean; others?: string[] } = {}): void {
  const others = opts.others ?? ['daigon', 'E-N'];
  document.body.innerHTML = `
    <div class="ds-root pf-root" data-mode="round" data-phase="answering">
      <div class="pf-room-privacy" aria-label="3S table ABCD"></div>
      <div class="pf-seat me"><div class="pf-name">Hoops McCann</div></div>
      ${others.map((n) => `<div class="pf-seat"><div class="pf-name">${n}</div><div class="pf-say">dog</div></div>`).join('')}
      <div class="ds-card"><div class="prompt">Name a domesticated animal</div></div>
      <div class="pf-status">▸ your puffer · type an answer</div><div class="ds-reject"></div>
      <input aria-label="Your answer" placeholder="${opts.mine === false ? 'daigon is up…' : 'your puffer — type!'}" class="ds-input">
      <button type="button" aria-label="Send answer">SEND</button>
    </div>`;
}

describe('Puffer Party', () => {
  it('reads the table: me, whose turn, the category', () => {
    table();
    const s = partyState()!;
    expect(s.me).toBe('Hoops McCann');
    expect(s.myTurn).toBe(true);
    expect(s.prompt).toBe('Name a domesticated animal');
    table({ mine: false });
    expect(partyState()!.myTurn).toBe(false);
  });

  it('sends with SEND and reads a rejection', async () => {
    table();
    const input = document.querySelector('input')!;
    document.querySelector('button')!.addEventListener('click', () => {
      document.querySelector('.ds-reject')!.textContent = `“${input.value}”: already said`;
      input.value = '';
    });
    expect(await partySend('dog')).toEqual({ kind: 'rejected', message: '“dog”: already said / ▸ your puffer · type an answer' });
  });

  it('notices a valid answer that went out while typing', async () => {
    table();
    const input = document.querySelector('input')!;
    input.addEventListener('input', () => {
      if (input.value === 'alpaca') input.placeholder = 'daigon is up…';
    });
    expect(await partySend('alpaca')).toEqual({ kind: 'passed' });
  });
});

const PS = (p: Partial<PartyState> = {}): PartyState => ({ mode: 'round', phase: 'answering', me: 'me', prompt: 'Name a fruit', myTurn: true, said: [], ...p });

function partyIo(states: PartyState[], verdicts: Record<string, 'passed' | 'rejected'>) {
  const sent: string[] = [];
  const notes: string[] = [];
  let i = 0;
  const io: PartyIo = {
    state: async () => states[Math.min(i, states.length - 1)] ?? null,
    wait: async () => (i < states.length ? states[i++] : null),
    send: async (a) => {
      sent.push(a);
      return verdicts[a] === 'passed' ? { kind: 'passed' } : { kind: 'rejected', message: `“${a}”: already said` };
    },
    guess: async (_p, tried) => ['apple', 'banana', 'kiwi'].filter((g) => !tried.some((t) => t.answer === g)),
    checkpoint: async () => true,
    progress: (t) => notes.push(t),
    sleep: async () => {},
  };
  return { io, sent, notes };
}

describe('Puffer Party loop', () => {
  it('skips answers already said and moves on after a rejection', async () => {
    const f = partyIo([PS({ said: ['apple'] }), PS({ said: ['apple'] })], { banana: 'rejected', kiwi: 'passed' });
    const r = await playParty(f.io, true);
    expect(f.sent).toEqual(['banana', 'kiwi']);
    expect(r.text).toMatch(/1 turn/);
  });

  it('only suggests when not sending (Auto Fill)', async () => {
    const f = partyIo([PS(), PS()], { apple: 'passed' });
    await playParty(f.io, false);
    expect(f.sent).toEqual([]);
    expect(f.notes.join(String.fromCharCode(10))).toMatch(/try: apple/);
  });

  it('stops asking for a category that has run out of answers', async () => {
    const f = partyIo(Array.from({ length: 30 }, () => PS({ myTurn: false })), {});
    const guess = vi.fn(async () => [] as string[]);
    f.io.guess = guess;
    await playParty(f.io, true);
    expect(guess).toHaveBeenCalledTimes(1);
  });

  it('retries a failing request only a few times per category', async () => {
    const f = partyIo(Array.from({ length: 30 }, () => PS({ myTurn: false })), {});
    const guess = vi.fn(async (): Promise<string[]> => {
      throw new Error('network');
    });
    f.io.guess = guess;
    await playParty(f.io, true);
    expect(guess).toHaveBeenCalledTimes(5);
  });

  it('when only suggesting, does not refill while it is not this player turn', async () => {
    // Others keep saying the suggested answers; the queue drops below three every time.
    const f = partyIo([PS({ myTurn: false }), PS({ myTurn: false, said: ['apple'] }), PS({ myTurn: false, said: ['apple', 'banana'] })], {});
    const guess = vi.fn(async (_p: string, tried: { answer: string }[]) => ['apple', 'banana', 'kiwi'].filter((g) => !tried.some((t) => t.answer === g)));
    f.io.guess = guess;
    await playParty(f.io, false);
    expect(guess).toHaveBeenCalledTimes(1);
  });
});

describe('answer-box pages', () => {
  function game(): void {
    // A generic word game: prompt, one box, a Go button, a verdict line; a new prompt after a hit.
    document.body.innerHTML = '<h1>Word Sprint</h1><div class="prompt">Name a colour</div><input id="a" placeholder="answer"><button id="go">Go</button><div role="status" id="v"></div>';
    const prompts = ['Name a colour', 'Name a planet'];
    const valid: Record<string, string[]> = { 'Name a colour': ['teal'], 'Name a planet': ['mars'] };
    let n = 0;
    document.getElementById('go')!.addEventListener('click', () => {
      const box = document.getElementById('a') as HTMLInputElement;
      const ok = valid[prompts[n]].includes(box.value.toLowerCase());
      document.getElementById('v')!.textContent = ok ? `Nice! +10` : `"${box.value}" is not valid`;
      box.value = '';
      if (ok) document.querySelector('.prompt')!.textContent = prompts[++n] ?? 'Finished';
    });
  }

  it('recognises the shape and reads verdicts', async () => {
    game();
    const s = qbState()!;
    expect(s.prompt).toBe('Name a colour');
    expect(await qbSend('red')).toEqual({ kind: 'rejected', message: '"red" is not valid' });
    expect((await qbSend('teal')).kind).toBe('accepted');
    expect(qbState()!.prompt).toBe('Name a planet');
  });

  it('is not used where there is more to answer than one box', () => {
    document.body.innerHTML = '<p class="prompt">Q</p><input><label><input type="radio">A</label><button>Go</button>';
    expect(qbState()).toBeNull();
    document.body.innerHTML = '<p class="prompt">Chat</p><input aria-label="Chat message"><button>Send</button>';
    expect(qbState()).toBeNull();
  });

  it('plays prompt after prompt with the real page', async () => {
    game();
    const sent: string[] = [];
    const lists: Record<string, string[]> = { 'Name a colour': ['red', 'teal'], 'Name a planet': ['mars'] };
    const io: QbIo = {
      state: async () => qbState(),
      type: async () => true,
      send: async (a): Promise<QbOutcome> => (sent.push(a), qbSend(a)),
      guess: async (p) => lists[p] ?? [],
      checkpoint: async () => true,
      progress: () => {},
      sleep: async (ms) => void (await new Promise((r) => setTimeout(r, Math.min(ms, 5)))),
    };
    const r = await playQuickBox(io, true);
    expect(sent).toEqual(['red', 'teal', 'mars']);
    expect(r!.text).toMatch(/2 answers taken, 1 rejected/);
  }, 20000);

  it('in Auto Fill only types the best answer', async () => {
    const typed: string[] = [];
    const st: QbState = { prompt: 'Name a colour', key: 'k', value: '', enabled: true, message: '' };
    const io: QbIo = {
      state: async () => st,
      type: async (a) => (typed.push(a), true),
      send: async () => ({ kind: 'stuck' }),
      guess: async () => ['teal', 'red'],
      checkpoint: async () => true,
      progress: () => {},
      sleep: async () => {},
    };
    const r = await playQuickBox(io, false);
    expect(typed).toEqual(['teal']);
    expect(r!.text).toMatch(/not sent/);
  });
});
