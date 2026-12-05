// Rarity guessing games (krillion.io): "name a type of X", where an answer must be valid and the
// fewer other players gave it, the more it scores. The model is asked for a ranked list of guesses
// at once, so a rejected guess can be followed by the next one without another round trip.

export interface Tried {
  answer: string;
  /** What the game said: its rejection message, or "accepted". */
  result: string;
}

export interface GuessInput {
  prompt: string;
  /** Guesses already sent for this prompt; never to be repeated. */
  tried: Tried[];
  /** How many guesses to ask for. */
  count: number;
  /** 'rare': the daily dive (rarer scores more). 'any': a turn game where any valid answer counts. */
  style?: 'rare' | 'any';
}

export const GUESS_SYSTEM = `You play a daily word game where each prompt asks for one example of a category ("Name a type of coffee or tea"). An answer only counts if it is a real, valid member of the category (the game checks it against its own list and may ask for a spelling fix). The fewer players who gave the same answer, the more it scores:
- Plankton (10 points): the answers everyone blurts out first.
- Too Clever (15): the famous "obscure" pick that people reach for to seem clever. Avoid these.
- Schooler (30): solid, fairly common answers.
- Rare (60): genuinely uncommon but recognisable.
- Deep Cut (85): true obscurity that is still clearly valid.
- One in a Krillion (100): one designated gem answer.
Only the first accepted answer of a prompt counts, and there are 25 seconds, so a wrong or invalid guess costs time but not points.

Reply with a ranked list of guesses, best expected score first:
- Prefer answers that are clearly valid and well documented but that few people would think of. Validity matters more than obscurity: an answer the game does not recognise scores nothing.
- Use the usual English name and spelling, 1-4 words, no explanations, no brand names unless the category asks for brands.
- Make the last two guesses safe, common answers, so the prompt does not end with nothing.
- Never repeat or rephrase a guess listed as already tried, and avoid near-duplicates of each other.`;

/** Puffer Party-style turn games: any valid answer passes, but one already said by anyone is rejected. */
export const PARTY_SYSTEM = `You play a fast multiplayer category game: players take turns naming one example of a category ("Name a kitchen utensil"); a valid answer that nobody has said yet in this category passes the turn on, and the clock is short.

Reply with a ranked list of answers to try in order:
- Every answer must clearly and unambiguously belong to the category, in its usual English name and spelling, 1-3 words.
- Others will take the most obvious answers first, so after two or three safe picks prefer valid answers that are less likely to have been said, without becoming doubtful.
- Never repeat or rephrase an answer listed as already said or tried, and avoid near-duplicates of each other.`;

export function guessSystem(input: GuessInput): string {
  return input.style === 'any' ? PARTY_SYSTEM : GUESS_SYSTEM;
}

export function guessText(input: GuessInput): string {
  const lines = [`Prompt: ${input.prompt}`, `Give ${input.count} guesses.`];
  if (input.tried.length) {
    lines.push('', 'Already tried for this prompt (do not repeat or rephrase):');
    for (const t of input.tried) lines.push(`- ${t.answer} -> ${t.result}`);
  }
  return lines.join('\n');
}

export const GUESS_SCHEMA = {
  type: 'object',
  properties: { guesses: { type: 'array', items: { type: 'string' } } },
  required: ['guesses'],
  additionalProperties: false,
} as const;

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The model's guesses, cleaned: trimmed, short, no duplicates and nothing already tried. */
export function parseGuesses(text: string, tried: Tried[]): string[] {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let list: unknown = [];
  try {
    list = (JSON.parse(text.slice(start, end + 1)) as { guesses?: unknown }).guesses;
  } catch {
    throw new Error('Claude returned unreadable guesses');
  }
  if (!Array.isArray(list)) throw new Error('Claude returned unreadable guesses');
  const seen = new Set(tried.map((t) => norm(t.answer)));
  const out: string[] = [];
  for (const g of list) {
    if (typeof g !== 'string') continue;
    const clean = g.replace(/\s+/g, ' ').trim().replace(/^["'“”]+|["'“”.]+$/g, '');
    const key = norm(clean);
    if (!key || clean.length > 60 || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export { norm as normaliseGuess };
