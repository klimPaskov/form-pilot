// Auto mode for sites that show one question at a time (Socrative): when a new question appears,
// ask the background worker to answer it, exactly as the single-question shortcut would. It only
// selects the answer; submitting stays with the user. Registered as a content script only while
// the auto setting is on.

// krillion.io: when a new prompt opens (its 3-second preview), the background worker plays it with
// the "play by itself" setting, sending guesses until one lands. Moving on to the next prompt
// (DESCEND) stays with the user.
const krillion = /(^|\.)krillion\.io$/.test(location.hostname);

if (krillion && window.top === window && !(globalThis as { __formPilotWatch?: boolean }).__formPilotWatch) {
  (globalThis as { __formPilotWatch?: boolean }).__formPilotWatch = true;
  let last = '';
  let pending = false;
  // The countdown changes the page several times a second, so this polls rather than waiting for quiet.
  const check = (attempt = 0): void => {
    const phase = document.querySelector<HTMLElement>('.ds-root')?.dataset.phase;
    const prompt = (document.querySelector('.ds-card .prompt')?.textContent ?? '').trim();
    if (pending || !prompt || prompt === last || (phase !== 'preview' && phase !== 'answering')) return;
    pending = true;
    chrome.runtime.sendMessage({ type: 'answer', mode: 'one', auto: true }, (reply) => {
      pending = false;
      if (chrome.runtime.lastError) return;
      if (reply?.started) last = prompt;
      else if (attempt < 5) setTimeout(() => check(attempt + 1), 700);
    });
  };
  setInterval(check, 250);
}

if (!krillion && window.top === window && !(globalThis as { __formPilotWatch?: boolean }).__formPilotWatch) {
  (globalThis as { __formPilotWatch?: boolean }).__formPilotWatch = true;

  let last = '';
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** Changes when the question changes, but not when an answer is merely selected. */
  const signature = (): string => {
    const area = document.querySelector('main') ?? document.body;
    return `${location.pathname}|${(area?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 400)}`;
  };
  const hasQuestion = (): boolean => !!document.querySelector('[role=radiogroup],[role=radio],[role=checkbox],input,textarea,select');

  const check = (attempt = 0): void => {
    const now = signature();
    // Only while a quiz is showing: the join and name screens have text fields that are not questions.
    if (/join|enter-name|login/.test(location.pathname)) return;
    if (now === last || !hasQuestion()) return;
    chrome.runtime.sendMessage({ type: 'answer', mode: 'one', auto: true }, (reply) => {
      if (chrome.runtime.lastError) return; // extension reloaded: stay quiet until the page reloads
      if (reply?.started) last = now;
      else if (attempt < 5) timer = setTimeout(() => check(attempt + 1), 1000); // worker was busy: try again
    });
  };

  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(check, 500); // let the new question finish rendering
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  timer = setTimeout(check, 800);
}
