import React, { useRef, useState } from 'react';
import { obsOverlayUrl } from '../lib/obs-overlay';

/**
 * Misc row for the current game's OBS overlay URL.
 * Collapsed it matches the other Misc actions. A click reveals the URL and Copy.
 */
export function ObsOverlayLink({
  gameId,
  initiallyOpen = false,
}: {
  gameId: number;
  /** First paint only. Used so the revealed row can be rendered without a click. */
  initiallyOpen?: boolean;
}) {
  const url = obsOverlayUrl(gameId);
  const urlRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(initiallyOpen);
  const [copied, setCopied] = useState(false);

  async function copyUrl() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      const input = document.createElement('textarea');
      input.value = url;
      input.setAttribute('readonly', '');
      input.style.position = 'fixed';
      input.style.left = '-9999px';
      document.body.appendChild(input);
      input.select();
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      input.remove();
    }
    if (!ok && urlRef.current) {
      const range = document.createRange();
      range.selectNodeContents(urlRef.current);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    setCopied(ok);
    window.setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="w-full py-3 px-4 text-sm text-blue-400 hover:bg-white/5 text-center transition-colors"
      >
        OBS Overlay
      </button>
      {open && (
        <div className="mx-auto flex w-full max-w-2xl flex-col items-center gap-1 px-4 pb-3 sm:flex-row sm:justify-center sm:gap-3">
          <code
            ref={urlRef}
            className="min-w-0 select-all break-all text-center font-mono text-[11px] leading-snug text-blue-300 sm:text-left"
          >
            {url}
          </code>
          <button
            type="button"
            onClick={() => { void copyUrl(); }}
            className="shrink-0 rounded px-3 py-1.5 text-sm text-blue-400 transition-colors hover:bg-white/5"
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
    </div>
  );
}
