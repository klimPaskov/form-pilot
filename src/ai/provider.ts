import type { Plan } from '../shared/agent';
import type { Answer, Question, Settings } from '../shared/types';
import type { PlanInput } from './agent-prompt';
import type { GuessInput } from './guess-prompt';

export interface ImageInput {
  caption: string;
  mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  /** Base64 without a data: prefix. */
  data: string;
}

export interface AskOptions {
  /** Skip optional request features (web search, refusal fallback) that the last call rejected. */
  plain?: boolean;
}

export interface AskResult {
  answer: Answer;
  /** True if the provider had to drop optional features; pass it back as `plain` next time. */
  plain: boolean;
}

export interface GuessResult {
  guesses: string[];
  plain: boolean;
}

export interface PlanResult {
  plan: Plan;
  plain: boolean;
}

/** The AI reasoning backend. Add a provider by implementing these methods. */
export interface Provider {
  /** Answers one structured question (the fast path). */
  answer(q: Question, images: ImageInput[], settings: Settings, opts?: AskOptions): Promise<AskResult>;
  /** Plans the next actions for whatever is on screen (the general mode). */
  plan(input: PlanInput, image: ImageInput | null, settings: Settings, opts?: AskOptions): Promise<PlanResult>;
  /** Ranked guesses for a rarity game prompt (krillion.io), best expected score first. */
  guess(input: GuessInput, settings: Settings, opts?: AskOptions): Promise<GuessResult>;
}

/** An error whose message is safe and useful to show to the user. */
export class ProviderError extends Error {
  /** `fatal`: the same request would fail again for any question (bad key, unknown model). */
  constructor(message: string, readonly fatal = false) {
    super(message);
  }
}
