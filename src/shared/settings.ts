import { apiInfo, cleanUrl, type ApiId } from './apis';
import type { Profile, RunMode, Settings } from './types';

export const MODE_NOTES: Record<RunMode, string> = {
  manual: 'Start works on what is on screen once (drag, match, sort, custom widgets). Nothing is submitted.',
  fill: 'Start answers everything, page after page, without submitting.',
  submit: 'For practice and test activities: answers, submits, checks the result and goes on to the end.',
};

// Replaced at build time with the keys from config.local.json (none in public builds).
interface Baked {
  api?: ApiId;
  keys: Partial<Record<ApiId, string>>;
}
declare const __BAKED__: Baked;
export const BAKED: Baked = typeof __BAKED__ !== 'undefined' ? __BAKED__ : { keys: {} };

export const DEFAULTS: Settings = {
  enabled: true,
  api: BAKED.api ?? 'deepseek',
  profiles: {},
  apiKey: '',
  model: 'claude-sonnet-5-5',
  effort: 'medium',
  explain: false,
  webSearch: true,
  indicator: 'minimal',
  visionFallback: true,
  touchButton: false,
  autoSocrative: true,
  runMode: 'manual',
  retries: 3,
  agent: true,
  trustedInput: 'auto',
  baseUrl: '',
};

/** Stored settings over defaults, with the key, model and address of the chosen service filled in. */
export function resolveSettings(stored: Partial<Settings> = {}): Settings {
  const s = { ...DEFAULTS, ...stored };
  // No service chosen yet: whoever already has a Claude key stays with Claude.
  const claudeOnly = stored.apiKey || (BAKED.keys.anthropic && !BAKED.keys.deepseek);
  if (!stored.api && !BAKED.api && claudeOnly) s.api = 'anthropic';
  const info = apiInfo(s.api);
  s.api = info.id;
  // Before other services were supported, Claude's key and model were stored at the top level.
  const p: Profile = { ...(info.id === 'anthropic' && { apiKey: stored.apiKey, model: stored.model, baseUrl: stored.baseUrl }), ...s.profiles[info.id] };
  s.apiKey = p.apiKey || BAKED.keys[info.id] || '';
  s.model = p.model || info.models[0]?.id || '';
  s.baseUrl = cleanUrl(p.baseUrl || info.baseUrl);
  return s;
}

const readStored = async (): Promise<Partial<Settings>> => ((await chrome.storage.local.get('settings')).settings ?? {}) as Partial<Settings>;

export async function loadSettings(): Promise<Settings> {
  return resolveSettings(await readStored());
}

/** Saves the key, model or address of one service. */
export async function saveProfile(api: ApiId, patch: Profile): Promise<void> {
  const { profiles } = await readStored();
  await saveSettings({ profiles: { ...profiles, [api]: { ...profiles?.[api], ...patch } } });
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  const stored = await readStored();
  await chrome.storage.local.set({ settings: { ...stored, ...patch } });
}
