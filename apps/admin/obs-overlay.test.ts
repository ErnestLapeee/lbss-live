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

test('the scoring control hides the url until OBS Overlay is clicked', () => {
  const closed = renderToStaticMarkup(createElement(ObsOverlayLink, { gameId: 93 }));
  assert.match(closed, /OBS Overlay/);
  assert.match(closed, /text-blue-400/);
  assert.match(closed, /aria-expanded="false"/);
  assert.doesNotMatch(closed, /scoreboard\.html/);
  assert.doesNotMatch(closed, />Copy</);
  assert.doesNotMatch(closed, /Browser source/);
  assert.doesNotMatch(closed, /transparent background/);
  assert.doesNotMatch(closed, /560/);
  assert.doesNotMatch(closed, /max-w-6xl|bg-black\/30/);

  const open = renderToStaticMarkup(createElement(ObsOverlayLink, { gameId: 93, initiallyOpen: true }));
  assert.match(open, /OBS Overlay/);
  assert.match(open, /aria-expanded="true"/);
  assert.match(open, /https:\/\/lbssweb-production\.up\.railway\.app\/obs\/scoreboard\.html\?game=93/);
  assert.match(open, />Copy</);
  assert.doesNotMatch(open, /Browser source/);
  assert.doesNotMatch(open, /transparent background/);
  assert.doesNotMatch(open, /560×160/);

  const other = renderToStaticMarkup(createElement(ObsOverlayLink, { gameId: 7, initiallyOpen: true }));
  assert.match(other, /scoreboard\.html\?game=7/);
  assert.doesNotMatch(other, /game=93/);
});
