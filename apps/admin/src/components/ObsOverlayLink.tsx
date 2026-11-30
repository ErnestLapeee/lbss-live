import React, { useRef, useState } from 'react';
import { obsOverlayUrl } from '../lib/obs-overlay';

/** Full OBS overlay URL, a copy button, and the browser-source size. */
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
    <div className="shrink-0 border-b border-white/10 bg-black/30 px-3 py-2">
      <div className="mx-auto flex max-w-6xl items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[10px] font-bold uppercase tracking-wide text-amber-200/90">OBS overlay</div>
          <code ref={urlRef} className="mt-0.5 block break-all font-mono text-[11px] leading-snug text-white/90">
            {url}
          </code>
        </div>
        <button
          type="button"
          onClick={() => { void copyUrl(); }}
          className="shrink-0 rounded-md bg-white/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-white hover:bg-white/25"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="mx-auto mt-1 max-w-6xl text-[11px] leading-snug text-white/50">
        OBS: Browser source, 560×160, transparent background.
      </p>
    </div>
  );
}
