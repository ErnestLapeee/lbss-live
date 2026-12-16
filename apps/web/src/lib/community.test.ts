import { afterEach, describe, expect, it, vi } from 'vitest';
import { visitEvent, sourceFor } from './community';
import { POST } from '../app/api/community/route';

const origin = 'https://lbss.example';
afterEach(() => vi.unstubAllGlobals());

describe('traffic', () => {
  it('uses broad channels and only counts a fresh visit after 30 minutes idle', () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => saved.get(key),
      setItem: (key: string, value: string) => saved.set(key, value),
    });
    const referrer = 'https://l.facebook.com/post?private=1';
    expect(sourceFor(origin + '/stats', origin)).toBe('Direct / unknown');
    expect(sourceFor('https://notfacebook.com', origin)).toBe('Other referral');
    expect(visitEvent('/players/example', referrer, origin, 1000)).toEqual({
      action: 'visit', source: 'Facebook', entry: true, section: 'players', slug: 'example', detail: 'batting',
    });
    expect(visitEvent('/media/playoffs', '', origin, 2000)).toEqual({
      action: 'visit', source: 'Facebook', entry: false, section: 'news', slug: 'playoffs',
    });
    expect(visitEvent('/news/playoffs', '', origin, 2000)).toEqual({
      action: 'visit', source: 'Facebook', entry: false, section: 'news', slug: 'playoffs',
    });
    expect(visitEvent('/teams/example', referrer, origin, 1802000)).toEqual({
      action: 'visit', source: 'Direct / unknown', entry: true, section: 'teams', slug: 'example',
    });
    expect([...saved.values()].join('')).not.toMatch(/private|example|https/);
  });

  it('only links pages after opt-in and rotates on timeout or withdrawal', async () => {
    vi.resetModules();
    const events = await import('./community');
    const start = events.visitEvent('/games/127/live', '', origin, 1000);
    expect(start).toMatchObject({ game: 127, detail: 'plays', entry: true });
    expect(start).not.toHaveProperty('visit');
    const joined = events.visitEvent('/games/127/live', '', origin, 2000, true, undefined, true);
    expect(joined).toMatchObject({ attach: true, visit: expect.any(String) });
    const tab = events.visitEvent('/games/127/live', '', origin, 3000, true, 'boxscore');
    expect(tab).toMatchObject({ tab: true, detail: 'boxscore', visit: Reflect.get(joined, 'visit') });
    expect(Reflect.get(tab, 'event')).not.toBe(Reflect.get(joined, 'event'));
    const later = events.visitEvent('/junioriem/7/statistika', '', origin, 1803000, true);
    expect(later).toMatchObject({ section: 'junioriem', detail: 'batting', entry: true });
    expect(Reflect.get(later, 'visit')).not.toBe(Reflect.get(joined, 'visit'));
    events.forgetSession();
    expect(events.visitEvent('/stats', '', origin, 1804000)).not.toHaveProperty('visit');
    expect(events.visitEvent('/players/test?name=private', '', origin, 1805000)).not.toHaveProperty('slug');
  });

  it('resolves both address families offline and leaves unmapped networks unknown', async () => {
    const { countryCode } = await import('./country');
    expect(await countryCode('8.8.8.8')).toBe('US');
    expect(await countryCode('2001:4860:4860::8888')).toBe('US');
    expect(await countryCode('127.0.0.1')).toBe('ZZ');
    expect(await countryCode('10.0.0.0')).toBe('ZZ');
    expect(await countryCode('invalid')).toBe('ZZ');
  });

  it('accepts only small same-site actions and sends no cookie or referrer upstream', async () => {
    const send = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ recorded: true }));
    vi.stubGlobal('fetch', send);
    const sendAction = (body: string, site = 'same-origin') => POST(new Request(origin + '/api/community', {
      method: 'POST', headers: { 'x-lbss-community': '1', 'sec-fetch-site': site, 'x-real-ip': '8.8.8.8', 'x-lbss-country': 'LV', cookie: 'x=1', referer: origin }, body,
    }));
    const body = JSON.stringify({ action: 'visit', section: 'home', source: 'Google', entry: true });
    expect((await sendAction(body, 'cross-site')).status).toBe(403);
    expect((await sendAction('x'.repeat(8200))).status).toBe(413);
    expect((await sendAction('{}')).status).toBe(400);
    expect(await (await sendAction(body)).json()).toEqual({ recorded: false });
    expect(send).not.toHaveBeenCalled();
    const comment = JSON.stringify({ action: 'comment', id: 1, name: 'Jo', message: 'Hello' });
    expect((await sendAction(comment)).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json' });
    expect(send.mock.calls[0][1].body).toBe(comment);
  });
});
