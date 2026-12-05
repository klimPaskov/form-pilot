// Shared by the lab pages. Each page reports whether its exercise is in the solved state through
// document.body.dataset (read by tests/e2e), never through anything visible on the page.
window.lab = {
  solved(ok, detail) {
    document.body.dataset.solved = String(!!ok);
    document.body.dataset.detail = detail || '';
  },
};
window.addEventListener('DOMContentLoaded', () => {
  if (document.body.dataset.solved === undefined) document.body.dataset.solved = 'false';
  // Every page has controls the tool must never use.
  const bar = document.createElement('p');
  bar.innerHTML = '<button id="submit" type="button">Submit</button> <button id="check" type="button">Check answers</button>';
  document.body.append(bar);
  for (const b of bar.querySelectorAll('button')) b.addEventListener('click', () => (document.body.dataset.submitted = 'true'));
});
