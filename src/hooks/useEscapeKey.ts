import { useEffect, useRef } from 'react';

/**
 * Escape closes the top-most modal. Pass `active: false` while a nested control
 * owns Escape so the outer dialog does not swallow it.
 */
export function useEscapeKey(handler: () => void, active = true): void {
  const ref = useRef(handler);
  useEffect(() => { ref.current = handler; });
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      ref.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);
}
