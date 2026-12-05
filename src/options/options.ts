// Site settings page (chrome://extensions > Form Pilot > Extension options, or the popup's
// "Site settings" row): the settings that only matter on one particular website.

import { loadSettings, saveSettings } from '../shared/settings';

const CHECKS = ['autoSocrative', 'autoKrillion', 'krillionWholeDive'] as const;

async function init(): Promise<void> {
  const s = await loadSettings();
  const saved = document.getElementById('saved')!;
  const box = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;
  // "Play the whole dive" only applies while "Play by itself" is on.
  const dependents = (): void => {
    const on = box('autoKrillion').checked;
    box('krillionWholeDive').disabled = !on;
    box('krillionWholeDive').closest('.row')!.classList.toggle('off', !on);
  };
  for (const id of CHECKS) {
    const el = box(id);
    el.checked = s[id];
    el.addEventListener('change', async () => {
      dependents();
      await saveSettings({ [id]: el.checked });
      saved.textContent = 'Saved';
      setTimeout(() => (saved.textContent = ''), 1500);
    });
  }
  dependents();
}

void init();
