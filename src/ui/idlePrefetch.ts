import { useEffect } from 'react';

/**
 * Warm lazily-imported chunks once the browser is idle.
 *
 * Code-splitting a dialog off the critical path trades download size for a
 * stall on first open. Fetching the chunk while the user is reading the screen
 * they already have buys back the stall without putting the bytes in front of
 * the first paint.
 */
export function useIdlePrefetch(loaders: ReadonlyArray<() => Promise<unknown>>): void {
  useEffect(() => {
    const warm = () => {
      for (const load of loaders) {
        void load().catch(() => {});
      }
    };
    if (typeof requestIdleCallback !== 'function') {
      const timer = setTimeout(warm, 3_000);
      return () => clearTimeout(timer);
    }
    const handle = requestIdleCallback(warm, { timeout: 5_000 });
    return () => cancelIdleCallback(handle);
    // The loader list is a module-level constant at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
