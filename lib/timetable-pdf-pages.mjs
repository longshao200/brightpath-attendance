/** Partition at measured lane boundaries so no course card crosses a page. */
export function timetablePdfBands(boundaries, capacity) {
  if (!(capacity > 0)) throw new Error('Invalid PDF page capacity.');
  const points = [...new Set(boundaries)].sort((a, b) => a - b);
  const pages = [];
  let start = points[0] ?? 0;
  const end = points.at(-1) ?? start;
  while (start < end) {
    const next = points.filter(point => point > start && point <= start + capacity).at(-1)
      ?? points.find(point => point > start);
    pages.push({ start, end: next });
    start = next;
  }
  return pages;
}
