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
      action: 'visit', source: 'Facebook', entry: true, section: 'players',
    });
    expect(visitEvent('/news/playoffs', '', origin, 2000)).toEqual({
      action: 'visit', source: 'Facebook', entry: false, section: 'news', slug: 'playoffs',
    });
    expect(visitEvent('/teams/example', referrer, origin, 1802000)).toEqual({
      action: 'visit', source: 'Direct / unknown', entry: true, section: 'teams',
    });
    expect([...saved.values()].join('')).not.toMatch(/private|example|https/);
  });

  it('accepts only small same-site actions and sends no cookie or referrer upstream', async () => {
    const send = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ recorded: true }));
    vi.stubGlobal('fetch', send);
    const sendAction = (body: string, site = 'same-origin') => POST(new Request(origin + '/api/community', {
      method: 'POST', headers: { 'x-lbss-community': '1', 'sec-fetch-site': site, cookie: 'x=1', referer: origin }, body,
    }));
    const body = JSON.stringify({ action: 'visit', section: 'home', source: 'Google', entry: true });
    expect((await sendAction(body, 'cross-site')).status).toBe(403);
    expect((await sendAction('x'.repeat(8200))).status).toBe(413);
    expect((await sendAction('{}')).status).toBe(400);
    expect((await sendAction(body)).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json' });
  });
});
