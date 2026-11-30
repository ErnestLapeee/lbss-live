/** Next scroll offset for the play-by-play list. Never targets the document. */
export function nextReplayScrollTop(input: {
  scrollTop: number;
  viewport: number;
  maxScroll: number;
  /** Pixels from the top of the list's visible box to the top of the row. Negative when the row is above. */
  rowOffset: number;
  rowHeight: number;
  padding?: number;
}): number {
  const pad = input.padding ?? 8;
  const { scrollTop, viewport, maxScroll, rowOffset, rowHeight } = input;
  if (!(viewport > pad * 2) || maxScroll <= 0 || !(rowHeight > 0)) return scrollTop;

  const viewTop = pad;
  const viewBottom = viewport - pad;
  const rowBottom = rowOffset + rowHeight;

  let delta = 0;
  if (rowHeight >= viewBottom - viewTop) {
    if (Math.abs(rowOffset - viewTop) < 1) return scrollTop;
    delta = rowOffset - viewTop;
  } else if (rowOffset >= viewTop && rowBottom <= viewBottom) {
    return scrollTop;
  } else if (rowOffset < viewTop) {
    delta = rowOffset - viewTop;
  } else {
    delta = rowBottom - viewBottom;
  }

  const next = scrollTop + delta;
  if (!Number.isFinite(next)) return scrollTop;
  return Math.max(0, Math.min(maxScroll, next));
}

export function findReplayRow(list: ParentNode, eventId: number, playId: string): HTMLElement | null {
  const matches = [...list.querySelectorAll<HTMLElement>(`[data-replay-event="${eventId}"]`)];
  const innermost = matches.find((node) => !matches.some((other) => other !== node && node.contains(other)));
  if (innermost) return innermost;
  return list.querySelector<HTMLElement>(`[data-replay-play="${playId}"]`);
}

/** Scroll the play list just enough to show the row. Leaves the document where it is. */
export function scrollReplayRowIntoList(list: HTMLElement, row: HTMLElement) {
  const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
  const rowOffset = row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientTop;
  const next = nextReplayScrollTop({
    scrollTop: list.scrollTop,
    viewport: list.clientHeight,
    maxScroll,
    rowOffset,
    rowHeight: row.getBoundingClientRect().height,
  });
  if (Math.abs(next - list.scrollTop) < 1) return;
  list.scrollTop = next;
}
