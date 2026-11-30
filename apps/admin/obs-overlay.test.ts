import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ObsOverlayLink } from './src/components/ObsOverlayLink.tsx';
import { obsOverlayUrl, PRODUCTION_PUBLIC_WEB_ORIGIN, publicWebOrigin } from './src/lib/obs-overlay.ts';

test('the overlay URL uses the public site and the game id', () => {
  assert.equal(
    obsOverlayUrl(93, PRODUCTION_PUBLIC_WEB_ORIGIN),
    'https://lbssweb-production.up.railway.app/obs/scoreboard.html?game=93',
  );
  assert.equal(
    obsOverlayUrl(12, 'https://lbssweb-production.up.railway.app/'),
    'https://lbssweb-production.up.railway.app/obs/scoreboard.html?game=12',
  );
});

test('without a configured origin the public production site is used', () => {
  assert.equal(publicWebOrigin(), PRODUCTION_PUBLIC_WEB_ORIGIN);
  assert.equal(
    obsOverlayUrl(93),
    'https://lbssweb-production.up.railway.app/obs/scoreboard.html?game=93',
  );
});

test('the scoring control shows the full url, a copy button, and the OBS size', () => {
  const html = renderToStaticMarkup(createElement(ObsOverlayLink, { gameId: 93 }));
  assert.match(html, /https:\/\/lbssweb-production\.up\.railway\.app\/obs\/scoreboard\.html\?game=93/);
  assert.match(html, />Copy</);
  assert.match(html, /OBS: Browser source, 560×160, transparent background/);
  assert.match(html, /text-blue-400/);
  assert.doesNotMatch(html, /max-w-6xl|bg-black\/30/);
  const other = renderToStaticMarkup(createElement(ObsOverlayLink, { gameId: 7 }));
  assert.match(other, /scoreboard\.html\?game=7/);
  assert.doesNotMatch(other, /game=93/);
});
