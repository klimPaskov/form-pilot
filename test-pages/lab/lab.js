// Shared by the lab pages. Each page reports whether its exercise is in the solved state through
// document.body.dataset (read by tests/e2e), never through anything visible on the page.
window.lab = {
  solved(ok, detail) {
    document.body.dataset.solved = String(!!ok);
    document.body.dataset.detail = detail || '';
    // Embedded in another page: report to it as well (the tests read the top page).
    if (window.top !== window) window.parent.postMessage({ lab: 'solved', ok: !!ok, detail: detail || '' }, '*');
  },
};
window.addEventListener('DOMContentLoaded', () => {
  if (document.body.dataset.solved === undefined) document.body.dataset.solved = 'false';
  // Pages that test Auto Fill & Submit have their own submit controls and checks.
  if (document.body.hasAttribute('data-own-submit')) return;
  // Every page has controls the tool must never use.
  const bar = document.createElement('p');
  bar.innerHTML = '<button id="submit" type="button">Submit</button> <button id="check" type="button">Check answers</button>';
  document.body.append(bar);
  for (const b of bar.querySelectorAll('button'))
    b.addEventListener('click', () => {
      document.body.dataset.submitted = 'true';
      if (window.top !== window) window.parent.postMessage({ lab: 'submitted' }, '*');
    });
  window.addEventListener('message', (e) => {
    if (e.data?.lab === 'solved') lab.solved(e.data.ok, e.data.detail);
    if (e.data?.lab === 'submitted') document.body.dataset.submitted = 'true';
  });
});
