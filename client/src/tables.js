// Phones show each table row as a card. CSS cannot read a column's heading for a cell, so this
// copies every heading into its cells' data-label once the table is on screen, for all pages.
function labelTables(root) {
  for (const table of root.querySelectorAll('table')) {
    const headings = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    if (!headings.length) continue;
    for (const row of table.querySelectorAll('tbody tr')) {
      [...row.children].forEach((cell, i) => {
        const label = headings[i] ?? '';
        if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
      });
    }
  }
}

/** Keeps table cells labelled as pages render and change. Only attributes are written, so the
 * observer (which watches added and removed nodes) does not trigger itself. */
export function watchTables(root = document.body) {
  let pending = false;
  const run = () => {
    pending = false;
    labelTables(root);
  };
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(run);
  }).observe(root, { childList: true, subtree: true, characterData: true });
  run();
}
