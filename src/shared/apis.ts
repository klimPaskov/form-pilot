// The AI services Form Pilot can talk to. Nearly every service speaks one of two request formats:
// Anthropic's Messages API or OpenAI's Chat Completions. The two "Other" entries cover the rest.

export type ApiId = 'anthropic' | 'deepseek' | 'openai' | 'gemini' | 'openrouter' | 'custom' | 'custom-anthropic';

export interface ApiInfo {
  id: ApiId;
  label: string;
  format: 'anthropic' | 'openai';
  /** Empty: the SDK's default (Anthropic), or entered by the user (Other). */
  baseUrl: string;
  /** Always offered; the first is the default. More are read from the service itself once a key is set. */
  models: { id: string; label: string }[];
  keyHint: string;
  /** The address is the user's to enter, and a key is optional (local servers have none). */
  custom?: boolean;
}

export const APIS: ApiInfo[] = [
  {
    id: 'anthropic',
    label: 'Claude (Anthropic)',
    format: 'anthropic',
    baseUrl: '',
    models: [
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5 (default)' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5 (fastest)' },
      { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      { id: 'claude-fable-5-2', label: 'Fable 5.2 (most capable)' },
    ],
    keyHint: 'sk-ant-...',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    format: 'openai',
    baseUrl: 'https://api.deepseek.com',
    models: [
      { id: 'deepseek-flash', label: 'Flash, latest (default)' },
      { id: 'deepseek-v4-pro', label: 'V4 Pro (no pictures or web search)' },
    ],
    keyHint: 'sk-...',
  },
  { id: 'openai', label: 'OpenAI', format: 'openai', baseUrl: 'https://api.openai.com/v1', models: [], keyHint: 'sk-...' },
  { id: 'gemini', label: 'Gemini (Google)', format: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', models: [], keyHint: 'API key' },
  { id: 'openrouter', label: 'OpenRouter', format: 'openai', baseUrl: 'https://openrouter.ai/api/v1', models: [], keyHint: 'sk-or-...' },
  { id: 'custom', label: 'Other (OpenAI format)', format: 'openai', baseUrl: '', models: [], keyHint: 'empty if not needed', custom: true },
  { id: 'custom-anthropic', label: 'Other (Anthropic format)', format: 'anthropic', baseUrl: '', models: [], keyHint: 'empty if not needed', custom: true },
];

export const apiInfo = (id: string): ApiInfo => APIS.find((a) => a.id === id) ?? APIS[0];

/** Whether the model can search the web. Claude and DeepSeek Flash bring their own search. */
export const canSearch = (api: string, model: string): boolean => api === 'anthropic' || (api === 'deepseek' && model !== 'deepseek-v4-pro');

/** An address as people paste it: without trailing slashes or the endpoint itself. */
export const cleanUrl = (url: string): string => url.trim().replace(/\/+$/, '').replace(/\/chat\/completions$|\/v1\/messages$/, '');
