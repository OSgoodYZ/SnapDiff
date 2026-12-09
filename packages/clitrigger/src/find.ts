// Ctrl+F in the Diff panel: where a text occurs in the rendered diff, as DOM ranges (painted with the
// CSS Custom Highlight API, so the diff is never re-rendered for a search).

/**
 * Every case-insensitive occurrence of `query` in the diff's code cells under `root`. A line's text can
 * be split across word-highlight spans, so each cell is searched as a whole. The +/- sign and line
 * numbers are not searched, and a context line shown on both sides of a split row counts once.
 */
export function findInDiff(root: Element, query: string): Range[] {
  if (!query) return [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const ranges: Range[] = [];
  for (const cell of root.querySelectorAll('td.sd-code')) {
    const left = cell.previousElementSibling?.previousElementSibling; // in a split row: the left code cell
    if (cell.classList.contains('sd-context') && left?.matches('td.sd-code.sd-context')) continue;
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!n.parentElement?.closest('.sd-sign')) nodes.push(n as Text);
    const text = nodes.map((n) => n.data).join('');
    for (const m of text.matchAll(pattern)) ranges.push(rangeOf(nodes, m.index, m.index + m[0].length));
  }
  return ranges;
}

/** The range from character `start` to `end` of the nodes' joined text. */
function rangeOf(nodes: Text[], start: number, end: number): Range {
  const range = document.createRange();
  let offset = 0;
  for (const n of nodes) {
    const next = offset + n.data.length;
    if (start >= offset && start < next) range.setStart(n, start - offset);
    if (end > offset && end <= next) { range.setEnd(n, end - offset); break; }
    offset = next;
  }
  return range;
}
