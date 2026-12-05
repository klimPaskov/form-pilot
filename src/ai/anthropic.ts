// Claude provider, built on the official SDK (which supplies retries with backoff for 429/5xx and
// connection errors, timeouts, and typed errors).

import Anthropic from '@anthropic-ai/sdk';
import type { Settings } from '../shared/types';
import { agentSystem, parsePlan, PLAN_SCHEMA, planText } from './agent-prompt';
import { GUESS_SCHEMA, guessSystem, guessText, parseGuesses } from './guess-prompt';
import { answerSchema, parseAnswer, SYSTEM, userText } from './prompt';
import { ProviderError, type ImageInput, type Provider } from './provider';

type Content = Anthropic.ContentBlockParam[];

function friendly(e: unknown): Error {
  if (e instanceof ProviderError) return e;
  if (e instanceof Anthropic.AuthenticationError) return new ProviderError('Invalid API key', true);
  if (e instanceof Anthropic.PermissionDeniedError) return new ProviderError('This API key cannot use that model', true);
  if (e instanceof Anthropic.NotFoundError) return new ProviderError('Model not found - check the model setting', true);
  if (e instanceof Anthropic.RateLimitError) return new ProviderError('Rate limited - try again in a moment');
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new ProviderError('Claude took too long to answer');
  if (e instanceof Anthropic.APIConnectionError) return new ProviderError('Network error - could not reach Claude');
  if (e instanceof Anthropic.APIError && /credit balance/i.test(e.message)) return new ProviderError('Your Anthropic account is out of credit - add credit in the Anthropic Console', true);
  if (e instanceof Anthropic.APIError) return new ProviderError(`Claude API error ${e.status ?? ''}: ${e.message}`.slice(0, 200));
  return e instanceof Error ? e : new Error(String(e));
}

const picture = (img: ImageInput): Content => [
  { type: 'text', text: img.caption },
  { type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } },
];

export function createAnthropicProvider(deps: { fetch?: typeof fetch; maxRetries?: number } = {}): Provider {
  /** One structured-output request; returns the reply text and whether optional features had to be dropped. */
  async function request(s: Settings, system: string, content: Content, schema: Record<string, unknown>, plainFirst: boolean): Promise<{ text: string; plain: boolean }> {
    const client = new Anthropic({
      apiKey: s.apiKey,
      dangerouslyAllowBrowser: true, // runs in the extension's own service worker, not in a web page
      maxRetries: deps.maxRetries ?? 2,
      timeout: 90_000,
      ...(s.baseUrl && { baseURL: s.baseUrl }),
      ...(deps.fetch && { fetch: deps.fetch }),
    });
    const base = {
      model: s.model,
      max_tokens: 8000,
      system,
      // Thinking stays adaptive (the default); effort is the speed/quality dial.
      output_config: { effort: s.effort, format: { type: 'json_schema' as const, schema } },
    };

    const run = async (plain: boolean): Promise<Anthropic.Message | Anthropic.Beta.BetaMessage> => {
      const messages: Anthropic.MessageParam[] = [{ role: 'user', content }];
      for (let turn = 0; turn < 4; turn++) {
        const res = plain
          ? await client.messages.create({ ...base, messages })
          : await client.beta.messages.create({
              ...base,
              messages,
              // If a safety classifier declines, the API re-runs the request on a fallback model.
              betas: ['server-side-fallback-2026-07-01'],
              fallbacks: 'default',
              ...(s.webSearch && { tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 2 }] }),
            } as unknown as Anthropic.Beta.MessageCreateParamsNonStreaming);
        // A server-side tool loop (web search) can pause; sending the turn back resumes it.
        if (res.stop_reason !== 'pause_turn') return res;
        messages.push({ role: 'assistant', content: res.content as Anthropic.ContentBlockParam[] });
      }
      throw new ProviderError('Claude did not finish answering');
    };

    let plain = plainFirst;
    let res: Awaited<ReturnType<typeof run>>;
    try {
      try {
        res = await run(plain);
      } catch (e) {
        // Web search or the fallback beta may be unavailable for this key/model: retry once without them.
        if (plain || !(e instanceof Anthropic.BadRequestError || e instanceof Anthropic.PermissionDeniedError)) throw e;
        plain = true;
        res = await run(true);
      }
    } catch (e) {
      throw friendly(e);
    }
    if (res.stop_reason === 'refusal') throw new ProviderError('Claude declined to answer this question');
    if (res.stop_reason === 'max_tokens') throw new ProviderError('The answer was cut off - try a lower effort setting');
    return { text: res.content.map((b) => (b.type === 'text' ? b.text : '')).join(''), plain };
  }

  return {
    async answer(q, images, s, opts = {}) {
      const content: Content = [...images.flatMap(picture), { type: 'text', text: userText(q, s.explain) }];
      const res = await request(s, SYSTEM, content, answerSchema(q.kind, s.explain), !!opts.plain);
      return { answer: parseAnswer(res.text), plain: res.plain };
    },

    async guess(input, s, opts = {}) {
      // The clock is running: answer quickly. Low effort and no web search keep a reply to a few seconds.
      const fast: Settings = { ...s, effort: 'low', webSearch: false };
      const res = await request(fast, guessSystem(input), [{ type: 'text', text: guessText(input) }], GUESS_SCHEMA as unknown as Record<string, unknown>, !!opts.plain);
      try {
        return { guesses: parseGuesses(res.text, input.tried), plain: res.plain };
      } catch (e) {
        throw new ProviderError(e instanceof Error ? e.message : String(e));
      }
    },

    async plan(input, image, s, opts = {}) {
      const content: Content = [...(image ? picture(image) : []), { type: 'text', text: planText(input) }];
      const res = await request(s, agentSystem(!!input.submit), content, PLAN_SCHEMA, !!opts.plain);
      try {
        return { plan: parsePlan(res.text), plain: res.plain };
      } catch (e) {
        throw new ProviderError(e instanceof Error ? e.message : String(e));
      }
    },
  };
}
