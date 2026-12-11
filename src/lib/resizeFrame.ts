/**
 * Watches `elements` and runs `onResize` with the latest entries on the next
 * animation frame, once per frame however many callbacks arrived. Layout
 * work done in the observer callback itself can raise the browser's "loop
 * completed with undelivered notifications" error. Returns a stop that also
 * cancels a pending frame.
 */
export function observeResizeNextFrame(
  elements: readonly Element[],
  onResize: (entries: ResizeObserverEntry[]) => void,
): () => void {
  let frame: number | null = null;
  let latest: ResizeObserverEntry[] = [];
  const observer = new ResizeObserver((entries) => {
    latest = entries;
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      onResize(latest);
    });
  });
  for (const element of elements) observer.observe(element);
  return () => {
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };
}
