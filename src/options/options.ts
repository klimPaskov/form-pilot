// Settings page (chrome://extensions > Form Pilot > Extension options, or the popup's
// "All settings" row): every setting, including the ones that only matter on particular websites.

import { BAKED_KEY, DEFAULTS, MODE_NOTES, MODELS, saveSettings } from '../shared/settings';
import type { RunMode, Settings } from '../shared/types';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const CHECKS = ['enabled', 'explain', 'webSearch', 'visionFallback', 'touchButton', 'agent', 'autoSocrative'] as const;
const SELECTS = ['model', 'effort', 'indicator', 'runMode'] as const;

async function init(): Promise<void> {
  const stored = ((await chrome.storage.local.get('settings')).settings ?? {}) as Partial<Settings>;
  const s = { ...DEFAULTS, ...stored };

  const saved = $('saved');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = async (patch: Partial<Settings>): Promise<void> => {
    await saveSettings(patch);
    saved.textContent = 'Saved';
    clearTimeout(timer);
    timer = setTimeout(() => (saved.textContent = ''), 1500);
  };

  const model = $<HTMLSelectElement>('model');
  const models = MODELS.some((m) => m.id === s.model) ? MODELS : [...MODELS, { id: s.model, label: s.model }];
  for (const m of models) model.add(new Option(m.label, m.id));

  for (const id of CHECKS) {
    const el = $<HTMLInputElement>(id);
    el.checked = s[id];
    el.addEventListener('change', () => void save({ [id]: el.checked }));
  }
  const note = $('modeNote');
  for (const id of SELECTS) {
    const el = $<HTMLSelectElement>(id);
    el.value = s[id];
    el.addEventListener('change', () => {
      if (id === 'runMode') note.textContent = MODE_NOTES[el.value as RunMode];
      void save({ [id]: el.value });
    });
  }
  note.textContent = MODE_NOTES[s.runMode];

  const retries = $<HTMLInputElement>('retries');
  retries.value = String(s.retries);
  retries.addEventListener('change', () => {
    const n = Math.max(0, Math.min(10, Math.round(Number(retries.value) || 0)));
    retries.value = String(n);
    void save({ retries: n });
  });

  const trusted = $<HTMLInputElement>('trustedInput');
  trusted.checked = s.trustedInput !== 'off';
  trusted.addEventListener('change', () => void save({ trustedInput: trusted.checked ? 'auto' : 'off' }));

  const key = $<HTMLInputElement>('apiKey');
  key.value = stored.apiKey ?? '';
  key.placeholder = BAKED_KEY ? 'built-in key' : 'sk-ant-...';
  $('keyNote').textContent = BAKED_KEY ? 'Leave empty to use the built-in key' : 'Stored only in this browser';
  key.addEventListener('change', () => void save({ apiKey: key.value.trim() }));

  // Chrome leaves a shortcut empty when its key is taken or refused; point that out.
  let missing = false;
  for (const c of await chrome.commands.getAll()) {
    const el = document.getElementById('key-' + c.name);
    if (!el) continue;
    el.textContent = c.shortcut || 'not set';
    el.classList.toggle('missing', !c.shortcut);
    missing ||= !c.shortcut;
  }
  if (missing) $('change').textContent = 'Set up';
  // Chrome only lets shortcuts be changed on its own page.
  $('change').addEventListener('click', () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
}

void init();
