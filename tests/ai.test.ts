// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createAnthropicProvider } from '../src/ai/anthropic';
import { answerSchema, parseAnswer, userText } from '../src/ai/prompt';
import { createOpenAiProvider } from '../src/ai/openai';
import { DEFAULTS, resolveSettings } from '../src/shared/settings';
import type { Question } from '../src/shared/types';

const q: Question = {
  kind: 'single',
  site: 'generic',
  prompt: 'Capital of France?',
  options: [{ id: 1, label: 'Berlin' }, { id: 2, label: 'Paris' }],
};
const settings = { ...DEFAULTS, apiKey: 'test-key' };

const message = (text: string, stop_reason = 'end_turn'): Response =>
  new Response(
    JSON.stringify({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: settings.model,
      content: text ? [{ type: 'text', text }] : [],
      stop_reason,
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
    { headers: { 'content-type': 'application/json' } },
  );
const badRequest = (): Response =>
  new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'nope' } }), {
    status: 400,
    headers: { 'content-type': 'application/json' },
  });

/** A fake fetch that replays canned responses and records request bodies. */
function fakeFetch(responses: (() => Response)[]) {
  const bodies: any[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return responses[bodies.length - 1]();
  }) as typeof globalThis.fetch;
  return { fetch, bodies };
}

describe('request construction', () => {
  it('renders the question compactly', () => {
    expect(userText(q, false)).toBe(
      'Single choice - pick exactly one option.\nQuestion: Capital of France?\nOptions:\n1. Berlin\n2. Paris',
    );
  });

  it('only asks for the fields a question kind needs', () => {
    const keys = (kind: Question['kind'], explain = false) => Object.keys((answerSchema(kind, explain) as any).properties);
    expect(keys('single')).toEqual(['answerable', 'confidence', 'choices']);
    expect(keys('longtext')).toEqual(['answerable', 'confidence', 'texts']);
    expect(keys('matching', true)).toEqual(['answerable', 'confidence', 'pairs', 'explanation']);
  });

  it('parses a reply even when it is wrapped in prose', () => {
    expect(parseAnswer('Sure: {"answerable":true,"confidence":"low","choices":[2]}')).toEqual({
      answerable: true,
      confidence: 'low',
      choices: [2],
    });
  });
});

describe('Claude provider', () => {
  it('sends model, effort, schema and web search, and returns the parsed answer', async () => {
    const { fetch, bodies } = fakeFetch([() => message('{"answerable":true,"confidence":"high","choices":[2]}')]);
    const res = await createAnthropicProvider({ fetch }).answer(q, [], settings);
    expect(res).toEqual({ answer: { answerable: true, confidence: 'high', choices: [2] }, plain: false });
    expect(bodies[0].model).toBe('claude-sonnet-5-5');
    expect(bodies[0].output_config.effort).toBe('medium');
    expect(bodies[0].output_config.format.type).toBe('json_schema');
    expect(bodies[0].tools[0].type).toBe('web_search_20260209');
    expect(bodies[0].fallbacks).toBe('default');
  });

  it('puts images before the question text', async () => {
    const { fetch, bodies } = fakeFetch([() => message('{"answerable":true,"confidence":"high","choices":[1]}')]);
    await createAnthropicProvider({ fetch }).answer(q, [{ caption: 'Figure:', mediaType: 'image/png', data: 'AAAA' }], settings);
    expect(bodies[0].messages[0].content.map((b: any) => b.type)).toEqual(['text', 'image', 'text']);
  });

  it('retries once without optional features when the API rejects them', async () => {
    const { fetch, bodies } = fakeFetch([badRequest, () => message('{"answerable":true,"confidence":"high","choices":[2]}')]);
    const res = await createAnthropicProvider({ fetch }).answer(q, [], settings);
    expect(res.plain).toBe(true);
    expect(bodies).toHaveLength(2);
    expect(bodies[1].tools).toBeUndefined();
    expect(bodies[1].fallbacks).toBeUndefined();
  });

  it('resumes a paused web-search turn', async () => {
    const { fetch, bodies } = fakeFetch([
      () => message('', 'pause_turn'),
      () => message('{"answerable":true,"confidence":"high","choices":[2]}'),
    ]);
    const res = await createAnthropicProvider({ fetch }).answer(q, [], settings);
    expect(res.answer.choices).toEqual([2]);
    expect(bodies[1].messages).toHaveLength(2);
  });

  it('reports refusals and bad keys as readable errors', async () => {
    const refused = fakeFetch([() => message('', 'refusal')]);
    await expect(createAnthropicProvider({ fetch: refused.fetch }).answer(q, [], settings)).rejects.toThrow('declined');
    const unauthorized = fakeFetch([
      () => new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'x' } }), { status: 401 }),
    ]);
    await expect(createAnthropicProvider({ fetch: unauthorized.fetch }).answer(q, [], settings)).rejects.toThrow('Invalid API key');
  });
});

describe('OpenAI-style providers', () => {
  const ds = resolveSettings({ api: 'deepseek', apiKey: 'claude-key', profiles: { deepseek: { apiKey: 'ds-key' } } });
  const reply = (content: string) => () => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  const fail = (status: number, message: string) => () => Response.json({ error: { message } }, { status });
  const good = reply('{"answerable":true,"confidence":"high","choices":[2]}');
  const pic = { caption: 'Figure:', mediaType: 'image/png' as const, data: 'AAAA' };

  it('keeps the keys of different services apart', () => {
    expect(ds).toMatchObject({ apiKey: 'ds-key', model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com' });
    expect(resolveSettings({ apiKey: 'old' })).toMatchObject({ api: 'anthropic', apiKey: 'old', baseUrl: '' });
    expect(resolveSettings({ api: 'deepseek', apiKey: 'claude-key' }).apiKey).toBe('');
    expect(resolveSettings({ api: 'custom', profiles: { custom: { baseUrl: 'http://localhost:1/v1/chat/completions/' } } }).baseUrl).toBe('http://localhost:1/v1');
  });

  it('asks DeepSeek with web search and pictures', async () => {
    const { fetch, bodies } = fakeFetch([good]);
    expect((await createOpenAiProvider({ fetch }).answer(q, [pic], ds)).answer.choices).toEqual([2]);
    expect(bodies[0]).toMatchObject({ model: 'deepseek-flash', reasoning_effort: 'high', tools: [{ type: 'deepseek_web_search' }] });
    expect(bodies[0].response_format).toBeUndefined();
    expect(bodies[0].messages[0].content).toContain(`Today is ${new Date().getFullYear()}-`);
    expect(bodies[0].messages[0].content).toContain('JSON schema');
    expect(bodies[0].messages[1].content.map((p: any) => p.type)).toEqual(['text', 'image_url', 'text']);
  });

  it('uses DeepSeek\'s JSON mode when it does not search', async () => {
    const { fetch, bodies } = fakeFetch([good, good, reply('I found {several} things'), good, fail(400, 'deepseek_web_search unavailable'), good]);
    const p = createOpenAiProvider({ fetch });
    await p.answer(q, [], { ...ds, webSearch: false });
    await p.answer(q, [], { ...ds, model: 'deepseek-v4-pro' });
    await p.answer(q, [], ds); // an unusable search reply is asked again without search
    await p.answer(q, [], ds); // a rejected search is dropped
    expect(bodies.map((b) => !!b.tools)).toEqual([false, false, true, false, true, false]);
    expect(bodies.map((b) => b.response_format?.type)).toEqual(['json_object', 'json_object', undefined, 'json_object', undefined, 'json_object']);
  });

  it('starts with DeepSeek Flash', () => {
    expect(resolveSettings({})).toMatchObject({ api: 'deepseek', model: 'deepseek-flash' });
  });

  it('sends no pictures to a text-only model and says so', async () => {
    const { fetch, bodies } = fakeFetch([good]);
    await createOpenAiProvider({ fetch }).answer(q, [pic], { ...ds, model: 'deepseek-v4-pro' });
    expect(bodies[0].messages[1].content).toContain('could not be sent');
  });

  it('drops rejected options and remembers it', async () => {
    const { fetch, bodies } = fakeFetch([fail(400, 'Unsupported parameter: reasoning_effort'), fail(400, 'response_format type unavailable'), fail(404, 'No endpoints found that support image input'), good, good]);
    const s = { ...ds, api: 'custom' as const, baseUrl: 'http://x/v1' };
    const p = createOpenAiProvider({ fetch });
    await p.answer(q, [pic], s);
    await p.answer(q, [pic], s);
    expect(bodies).toHaveLength(5);
    expect(bodies[4].reasoning_effort).toBeUndefined();
    expect(bodies[4].response_format.type).toBe('json_object');
    expect(typeof bodies[4].messages[1].content).toBe('string');
  });

  it('asks again after an empty reply and ignores inline thoughts', async () => {
    const { fetch } = fakeFetch([reply('  '), reply('<think>{hm}</think>```json\n{"answerable":true,"confidence":"low","choices":[1]}\n```')]);
    expect((await createOpenAiProvider({ fetch }).answer(q, [], ds)).answer.choices).toEqual([1]);
  });

  it('reports account problems, and retries a busy server', async () => {
    const run = (...r: (() => Response)[]) => createOpenAiProvider({ fetch: fakeFetch(r).fetch, retryDelay: 1 }).answer(q, [], ds);
    await expect(run(fail(402, 'Insufficient Balance'))).rejects.toMatchObject({ message: 'Your DeepSeek account is out of credit', fatal: true });
    await expect(run(fail(401, 'x'))).rejects.toThrow('Invalid DeepSeek API key');
    expect((await run(fail(503, 'busy'), good)).answer.choices).toEqual([2]);
  });

  it('uses the plain Anthropic format for other Anthropic-style services', async () => {
    const { fetch, bodies } = fakeFetch([() => message('{"answerable":true,"confidence":"high","choices":[2]}')]);
    await createAnthropicProvider({ fetch }).answer(q, [], { ...ds, api: 'custom-anthropic', baseUrl: 'https://x/anthropic' });
    expect(bodies[0].output_config).toBeUndefined();
    expect(bodies[0].tools).toBeUndefined();
    expect(bodies[0].system).toContain('JSON schema');
  });
});
