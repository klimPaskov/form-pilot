// Settings popup. Optional: the extension works with its defaults without ever opening this.

import { BAKED_KEY, DEFAULTS, MODELS, saveSettings } from '../shared/settings';
import type { RunMode, Settings } from '../shared/types';

const MODE_NOTES: Record<RunMode, string> = {
  manual: 'Start works on what is on screen once (drag, match, sort, custom widgets). Nothing is submitted.',
  fill: 'Start answers everything, page after page, without submitting.',
  submit: 'For practice and test activities: answers, submits, checks the result and goes on to the end.',
};

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const CHECKS = ['enabled', 'explain', 'webSearch', 'visionFallback', 'touchButton', 'agent'] as const;
const SELECTS = ['model', 'effort', 'indicator'] as const;

async function init(): Promise<void> {
  const stored = ((await chrome.storage.local.get('settings')).settings ?? {}) as Partial<Settings>;
  const s = { ...DEFAULTS, ...stored };

  const model = $<HTMLSelectElement>('model');
  const models = MODELS.some((m) => m.id === s.model) ? MODELS : [...MODELS, { id: s.model, label: s.model }];
  for (const m of models) model.add(new Option(m.label, m.id));

  for (const id of CHECKS) {
    const el = $<HTMLInputElement>(id);
    el.checked = s[id];
    el.addEventListener('change', () => void saveSettings({ [id]: el.checked }));
  }
  for (const id of SELECTS) {
    const el = $<HTMLSelectElement>(id);
    el.value = s[id];
    el.addEventListener('change', () => void saveSettings({ [id]: el.value }));
  }

  const trusted = $<HTMLInputElement>('trustedInput');
  trusted.checked = s.trustedInput !== 'off';
  trusted.addEventListener('change', () => void saveSettings({ trustedInput: trusted.checked ? 'auto' : 'off' }));

  const key = $<HTMLInputElement>('apiKey');
  key.value = stored.apiKey ?? '';
  key.placeholder = BAKED_KEY ? 'built-in key' : 'sk-ant-...';
  $('keyNote').textContent = BAKED_KEY ? 'Leave empty to use the built-in key' : 'Stored only in this browser';
  key.addEventListener('change', () => void saveSettings({ apiKey: key.value.trim() }));

  // Chrome leaves a shortcut empty when its key is taken by another extension, or when it refuses
  // the key; point that out, since the shortcuts are the main way to use the extension.
  let missing = false;
  for (const c of await chrome.commands.getAll()) {
    const el = document.getElementById('key-' + c.name);
    if (!el) continue;
    el.textContent = c.shortcut || 'not set';
    el.classList.toggle('missing', !c.shortcut);
    missing ||= !c.shortcut;
  }
  if (missing) $('change').textContent = 'Set up';
  // Settings for particular websites live on their own page.
  $('sites').addEventListener('click', () => {
    void chrome.runtime.openOptionsPage();
    window.close();
  });
  // Chrome only lets shortcuts be changed on its own page.
  $('change').addEventListener('click', () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
  // ---- run mode and controls ----
  const note = $('modeNote');
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name=runMode]')) {
    radio.checked = radio.value === s.runMode;
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      note.textContent = MODE_NOTES[radio.value as RunMode];
      void saveSettings({ runMode: radio.value as RunMode });
    });
  }
  note.textContent = MODE_NOTES[s.runMode];
  const retries = $<HTMLInputElement>('retries');
  retries.value = String(s.retries);
  retries.addEventListener('change', () => void saveSettings({ retries: Math.max(0, Math.min(10, Math.round(Number(retries.value) || 0))) }));

  const start = $<HTMLButtonElement>('start');
  const pause = $<HTMLButtonElement>('pause');
  const stop = $<HTMLButtonElement>('stop');
  const runText = $('runText');
  type Run = { active: boolean; paused: boolean; text: string };
  const show = (r: Run | undefined): void => {
    const active = !!r?.active;
    start.disabled = active;
    pause.disabled = stop.disabled = !active;
    pause.textContent = r?.paused ? 'Resume' : 'Pause';
    runText.textContent = r?.text ?? '';
  };
  show((await chrome.storage.session.get('run')).run as Run | undefined);
  chrome.storage.session.onChanged.addListener((c) => c.run && show(c.run.newValue as Run));
  start.addEventListener('click', () => {
    void chrome.runtime.sendMessage({ type: 'control', action: 'start' });
    // Manual runs are short and quiet: the popup can close. Automatic runs stay visible here.
    if ((document.querySelector<HTMLInputElement>('input[name=runMode]:checked')?.value ?? 'manual') === 'manual') window.close();
  });
  pause.addEventListener('click', () => void chrome.runtime.sendMessage({ type: 'control', action: pause.textContent === 'Resume' ? 'resume' : 'pause' }));
  stop.addEventListener('click', () => void chrome.runtime.sendMessage({ type: 'control', action: 'stop' }));

  for (const button of document.querySelectorAll<HTMLElement>('button[data-mode]')) {
    button.addEventListener('click', () => {
      void chrome.runtime.sendMessage({ type: 'answer', mode: button.dataset.mode });
      window.close();
    });
  }
}

void init();
