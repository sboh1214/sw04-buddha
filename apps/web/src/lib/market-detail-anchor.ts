/** The book, fills and personal panels above the tabs arrive independently.
 * Keep the fragment aligned while it has focus, however late a panel loads.
 * Any reader interaction hands control back without focusing a second time. */
export function revealMarketAnchor(target: HTMLElement, column: HTMLElement) {
  const events = new AbortController();
  const { signal } = events;
  const position = () => ({ top: target.getBoundingClientRect().top, y: window.scrollY });
  const align = () => {
    target.scrollIntoView({ block: 'start', behavior: 'instant' });
    return position();
  };
  let placed: ReturnType<typeof position>;
  function maintain() {
    if (signal.aborted || document.activeElement !== target) return stop();
    const next = position();
    if (Math.abs(next.top - placed.top) <= 1) {
      // Native anchoring already preserved the heading.
      placed = next;
      return;
    }
    // Native scrolling may compensate for only part of a layout shift.
    // A scrollbar move alone leaves the target's document position intact.
    const shift = next.top + next.y - (placed.top + placed.y);
    if (Math.abs(shift) <= 1) {
      // A shorter page can also clamp the viewport to the new bottom.
      const root = document.scrollingElement;
      const bottom = root && root.scrollHeight - root.clientHeight;
      if (bottom === null || placed.y <= bottom + 1 || Math.abs(next.y - bottom) > 1) return stop();
    }
    placed = align();
  }
  const observer = new ResizeObserver(maintain);
  const frame = requestAnimationFrame(() => {
    target.focus({ preventScroll: true });
    placed = align();
    observer.observe(column);
    target.addEventListener('blur', stop, { signal });
    window.addEventListener('scroll', maintain, { passive: true, signal });
  });
  function stop() {
    cancelAnimationFrame(frame);
    observer.disconnect();
    events.abort();
  }
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(event, stop, { capture: true, passive: true, signal });
  }
  return stop;
}
