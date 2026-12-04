import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { injectedPublicWebOrigin } from './resolve-public-web-origin.mjs';
import { ObsOverlayLink } from './src/components/ObsOverlayLink.tsx';
import {
  LOCAL_DEV_WEB_ORIGIN,
  obsOverlayUrl,
  PRODUCTION_PUBLIC_WEB_ORIGIN,
  publicWebOrigin,
} from './src/lib/obs-overlay.ts';

const PUBLIC_ADMIN_HOST = 'lbssadmin-production.up.railway.app';

test('the overlay URL uses the public site and the game id', () => {
  assert.equal(
    obsOverlayUrl(93, PRODUCTION_PUBLIC_WEB_ORIGIN),
    'https://lbssweb-production.up.railway.app/obs/scoreboard.html?game=93',
  );
  assert.equal(
    obsOverlayUrl(12, 'https://lbssweb-production.up.railway.app/'),
    'https://lbssweb-production.up.railway.app/obs/scoreboard.html?game=12',
  );
  assert.equal(
    obsOverlayUrl(105, PRODUCTION_PUBLIC_WEB_ORIGIN),
    'https://lbssweb-production.up.railway.app/obs/scoreboard.html?game=105',
  );
});

test('without a configured origin the public production site is used', () => {
  assert.equal(publicWebOrigin(), PRODUCTION_PUBLIC_WEB_ORIGIN);
  assert.equal(
    obsOverlayUrl(93),
    'https://lbssweb-production.up.railway.app/obs/scoreboard.html?game=93',
  );
});

test('a localhost WEB_URL is ignored when the admin page is not on localhost', () => {
  for (const configured of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) {
    assert.equal(
      publicWebOrigin({ configured, pageHostname: PUBLIC_ADMIN_HOST }),
      PRODUCTION_PUBLIC_WEB_ORIGIN,
    );
  }
  assert.equal(
    obsOverlayUrl(105, publicWebOrigin({ configured: 'http://localhost:3000', pageHostname: PUBLIC_ADMIN_HOST })),
    'https://lbssweb-production.up.railway.app/obs/scoreboard.html?game=105',
  );
  assert.equal(
    publicWebOrigin({ configured: '', pageHostname: PUBLIC_ADMIN_HOST }),
    PRODUCTION_PUBLIC_WEB_ORIGIN,
  );
  assert.equal(
    publicWebOrigin({ configured: null, pageHostname: 'lbssadmin.railway.internal' }),
    PRODUCTION_PUBLIC_WEB_ORIGIN,
  );
});

test('localhost:3000 is used only when the admin page itself is opened on localhost', () => {
  for (const pageHostname of ['localhost', '127.0.0.1', '[::1]', 'admin.localhost']) {
    assert.equal(publicWebOrigin({ configured: '', pageHostname }), LOCAL_DEV_WEB_ORIGIN);
    assert.equal(
      publicWebOrigin({ configured: 'http://localhost:3000', pageHostname }),
      LOCAL_DEV_WEB_ORIGIN,
    );
  }
  assert.equal(
    obsOverlayUrl(105, publicWebOrigin({ configured: null, pageHostname: 'localhost' })),
    'http://localhost:3000/obs/scoreboard.html?game=105',
  );
});

test('a public WEB_URL or VITE_WEB_URL is used when set', () => {
  const configured = 'https://preview.example.com/ignored-path';
  assert.equal(
    publicWebOrigin({ configured, pageHostname: PUBLIC_ADMIN_HOST }),
    'https://preview.example.com',
  );
  assert.equal(
    publicWebOrigin({ configured, pageHostname: 'localhost' }),
    'https://preview.example.com',
  );
  assert.equal(
    obsOverlayUrl(105, publicWebOrigin({ configured: 'https://lbssweb-production.up.railway.app/', pageHostname: PUBLIC_ADMIN_HOST })),
    'https://lbssweb-production.up.railway.app/obs/scoreboard.html?game=105',
  );
});

test('the admin server does not publish a localhost WEB_URL', () => {
  assert.equal(injectedPublicWebOrigin({ WEB_URL: 'http://localhost:3000' }), '');
  assert.equal(injectedPublicWebOrigin({ VITE_WEB_URL: 'http://127.0.0.1:3000/' }), '');
  assert.equal(injectedPublicWebOrigin({}), '');
  assert.equal(
    injectedPublicWebOrigin({ WEB_URL: 'https://lbssweb-production.up.railway.app/' }),
    'https://lbssweb-production.up.railway.app',
  );
  assert.equal(
    injectedPublicWebOrigin({
      WEB_URL: 'http://localhost:3000',
      VITE_WEB_URL: 'https://preview.example.com',
    }),
    'https://preview.example.com',
  );
  assert.equal(injectedPublicWebOrigin({ WEB_URL: 'not a url' }), '');
});

function loaderArgv(): string[] {
  const kept: string[] = [];
  const argv = process.execArgv;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--test' || arg.startsWith('--test-')) continue;
    if (arg === '--eval' || arg === '-e') {
      i += 1;
      continue;
    }
    kept.push(arg);
  }
  return kept;
}

function overlayUrlFromPage(windowStub: { __LBSS_WEB_URL__?: string; hostname: string }): string {
  const script = `
    globalThis.window = {
      __LBSS_WEB_URL__: ${JSON.stringify(windowStub.__LBSS_WEB_URL__ ?? '')},
      location: { hostname: ${JSON.stringify(windowStub.hostname)} },
    };
    const { obsOverlayUrl } = await import(${JSON.stringify(new URL('./src/lib/obs-overlay.ts', import.meta.url).href)});
    process.stdout.write(obsOverlayUrl(105));
  `;
  const result = spawnSync(process.execPath, [...loaderArgv(), '--input-type=module', '-e', script], {
    cwd: new URL('.', import.meta.url),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

test('the page reads an injected localhost WEB_URL and still picks the public site off localhost', () => {
  assert.equal(
    overlayUrlFromPage({ __LBSS_WEB_URL__: 'http://localhost:3000', hostname: PUBLIC_ADMIN_HOST }),
    'https://lbssweb-production.up.railway.app/obs/scoreboard.html?game=105',
  );
});

test('the page uses localhost:3000 when the admin page itself is opened on localhost', () => {
  assert.equal(
    overlayUrlFromPage({ __LBSS_WEB_URL__: 'http://localhost:3000', hostname: 'localhost' }),
    'http://localhost:3000/obs/scoreboard.html?game=105',
  );
  assert.equal(
    overlayUrlFromPage({ hostname: 'localhost' }),
    'http://localhost:3000/obs/scoreboard.html?game=105',
  );
});

test('the page uses an injected public WEB_URL when set', () => {
  assert.equal(
    overlayUrlFromPage({ __LBSS_WEB_URL__: 'https://preview.example.com/', hostname: PUBLIC_ADMIN_HOST }),
    'https://preview.example.com/obs/scoreboard.html?game=105',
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
