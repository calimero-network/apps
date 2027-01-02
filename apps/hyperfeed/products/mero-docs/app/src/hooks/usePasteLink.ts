// A web address pasted on a page while no field has the focus.

import { useEffect, useRef } from 'react';
import { typedLink } from '@/lib/embeds';

const TAKES_TEXT = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"]';

/** Calls `onLink` with such an address, while `on`. Text that is not exactly one is left alone. */
export function usePasteLink(on: boolean, onLink: (url: string) => void): void {
  const latest = useRef(onLink);
  latest.current = onLink;
  useEffect(() => {
    if (!on) return;
    const pasted = (e: ClipboardEvent) => {
      if (e.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      if ([e.target, document.activeElement].some((el) => el instanceof Element && el.closest(TAKES_TEXT))) return;
      const text = e.clipboardData?.getData('text/plain').trim() ?? '';
      const url = /^https?:\/\//i.test(text) ? typedLink(text) : null;
      if (!url) return;
      e.preventDefault();
      latest.current(url);
    };
    document.addEventListener('paste', pasted);
    return () => document.removeEventListener('paste', pasted);
  }, [on]);
}
