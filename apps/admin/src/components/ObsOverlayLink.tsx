import React, { useRef, useState } from 'react';
import { obsOverlayUrl } from '../lib/obs-overlay';

/**
 * OBS overlay URL for the current game, shown as a row in the scorer Misc list.
 * Full URL, a copy button, and the browser-source size.
 */
export function ObsOverlayLink({ gameId }: { gameId: number }) {
  const url = obsOverlayUrl(gameId);
  const urlRef = useRef<HTMLElement>(null);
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
    <div className="px-4 py-3 text-center">
      <div className="text-[10px] font-bold uppercase tracking-wide text-white/40">OBS overlay</div>
      <div className="mx-auto mt-1.5 flex w-full max-w-2xl flex-col items-center gap-1 sm:flex-row sm:justify-center sm:gap-3">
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
      <p className="mt-1.5 text-[11px] leading-snug text-white/40">
        OBS: Browser source, 560×160, transparent background.
      </p>
    </div>
  );
}
