// The API part of the popup and the settings page: which service, its address, key and model.
// Each service keeps its own key and model, so switching back and forth loses nothing.

import { apiInfo, APIS, canSearch, cleanUrl, type ApiId } from './apis';
import { BAKED, loadSettings, saveProfile, saveSettings } from './settings';
import type { Profile } from './types';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const OTHER = '(other)';
const NOT_CHAT = /embed|whisper|tts|dall-e|image|moderation|realtime|audio|transcri|veo|speech/i;

export async function initApi(onSaved: () => void = () => {}): Promise<void> {
  const api = $<HTMLSelectElement>('api');
  const url = $<HTMLInputElement>('baseUrl');
  const key = $<HTMLInputElement>('apiKey');
  const model = $<HTMLSelectElement>('model');
  const other = $<HTMLInputElement>('modelOther');
  const note = $('keyNote');
  for (const a of APIS) api.add(new Option(a.label, a.id));

  let latest = 0;
  const refresh = async (): Promise<void> => {
    const turn = ++latest;
    const s = await loadSettings();
    if (turn !== latest) return;
    const info = apiInfo(s.api);
    const baked = BAKED.keys[info.id];
    api.value = info.id;
    $('urlRow').hidden = !info.custom;
    $('webRow').hidden = !canSearch(info.id, s.model);
    url.value = s.baseUrl;
    key.value = s.apiKey === baked ? '' : s.apiKey;
    key.placeholder = baked ? 'built-in key' : info.keyHint;
    note.textContent = baked ? 'Leave empty to use the built-in key' : 'Stored only in this browser';

    const list = (found: string[]): void => {
      const all = [...info.models, ...found.filter((id) => !info.models.some((k) => k.id === id)).map((id) => ({ id, label: id }))];
      if (s.model && !all.some((m) => m.id === s.model)) all.unshift({ id: s.model, label: s.model });
      model.replaceChildren();
      if (!s.model) model.add(new Option('Choose...', ''));
      for (const m of all) model.add(new Option(m.label, m.id));
      model.add(new Option('Other...', OTHER));
      model.value = s.model;
    };
    list([]);
    other.hidden = true;

    // Ask the service which models it has. Free, and it shows at once whether the key is accepted.
    if (info.format !== 'openai' || !s.baseUrl || (!s.apiKey && !info.custom)) return;
    try {
      const res = await fetch(`${s.baseUrl}/models`, { headers: s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {}, signal: AbortSignal.timeout(10_000) });
      if (turn !== latest) return;
      if (res.status === 401 || res.status === 403) note.textContent = 'This key was not accepted';
      if (!res.ok) return;
      const data = ((await res.json()) as { data?: { id?: unknown }[] }).data ?? [];
      if (turn !== latest || !other.hidden) return;
      list(data.map((m) => String(m.id ?? '').replace(/^models\//, '')).filter((id) => id && !NOT_CHAT.test(id)).sort());
    } catch {
      // no list: the model can still be typed in
    }
  };

  // The service a field belongs to is the one shown when it was edited, even if it is being switched.
  let shown = '';
  const save = async (patch: Profile): Promise<void> => {
    await saveProfile(shown as ApiId, patch);
    onSaved();
    await refresh();
  };
  api.addEventListener('change', () => {
    shown = api.value;
    void saveSettings({ api: shown as ApiId }).then(onSaved).then(refresh);
  });
  url.addEventListener('change', () => void save({ baseUrl: cleanUrl(url.value) }));
  key.addEventListener('change', () => void save({ apiKey: key.value.trim() }));
  model.addEventListener('change', () => {
    if (model.value !== OTHER) return void save({ model: model.value });
    other.hidden = false;
    other.value = '';
    other.focus();
  });
  other.addEventListener('change', () => {
    if (other.value.trim()) void save({ model: other.value.trim() });
  });
  await refresh();
  shown ||= api.value;
}
