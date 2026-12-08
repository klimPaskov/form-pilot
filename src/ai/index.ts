// Picks the backend for the API chosen in the settings.

import { apiInfo } from '../shared/apis';
import type { Settings } from '../shared/types';
import { createAnthropicProvider } from './anthropic';
import { createOpenAiProvider } from './openai';
import type { Provider } from './provider';

export function createProvider(): Provider {
  const anthropic = createAnthropicProvider();
  const openai = createOpenAiProvider();
  const pick = (s: Settings): Provider => (apiInfo(s.api).format === 'anthropic' ? anthropic : openai);
  return {
    answer: (q, images, s, opts) => pick(s).answer(q, images, s, opts),
    plan: (input, image, s, opts) => pick(s).plan(input, image, s, opts),
    guess: (input, s, opts) => pick(s).guess(input, s, opts),
  };
}
