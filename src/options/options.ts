// Site settings page (chrome://extensions > Form Pilot > Extension options, or the popup's
// "Site settings" row): the settings that only matter on particular websites.

import { loadSettings, saveSettings } from '../shared/settings';

async function init(): Promise<void> {
  const s = await loadSettings();
  const saved = document.getElementById('saved')!;
  const done = (): void => {
    saved.textContent = 'Saved';
    setTimeout(() => (saved.textContent = ''), 1500);
  };
  const social = document.getElementById('autoSocrative') as HTMLInputElement;
  social.checked = s.autoSocrative;
  social.addEventListener('change', async () => {
    await saveSettings({ autoSocrative: social.checked });
    done();
  });
}

void init();
