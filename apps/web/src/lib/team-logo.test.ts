import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { resolveTeamLogoUrl } from './team-logo';

const overlaySource = readFileSync(new URL('../../public/obs/scoreboard.html', import.meta.url), 'utf8');
const overlayStart = overlaySource.indexOf('function resolveTeamLogoUrl');
const overlayEnd = overlaySource.indexOf('const params = new URLSearchParams');
const overlayLogoUrl = runInNewContext(
  `${overlaySource.slice(overlayStart, overlayEnd)}\nresolveTeamLogoUrl`,
  { URL },
);

const samples = [
  null,
  undefined,
  '',
  '   ',
  '/api/public/teams/10/logo?v=1791312582455',
  '/api/public/teams/10/logo',
  '/api/proxy/public/teams/10/logo?v=2',
  'https://api.internal.example/api/public/teams/10/logo?v=3',
  'https://lbssweb-production.up.railway.app/api/public/teams/7/logo',
  'http://localhost:3002/api/proxy/public/teams/4/logo?v=1',
  'teams/10/logo?v=2',
  '/teams/15/logo',
  'public/teams/8/logo',
  'api/public/teams/3/logo',
  'https://cdn.example.com/logos/platone.png',
  '//cdn.example.com/logo.png',
  '/uploads/red.png',
  'uploads/red.png',
  'data:image/png;base64,aaaa',
];

describe('resolveTeamLogoUrl', () => {
  it('matches the copy in the OBS overlay', () => {
    for (const sample of samples) {
      expect(overlayLogoUrl(sample)).toBe(resolveTeamLogoUrl(sample));
    }
  });

  it('leaves missing values empty', () => {
    expect(resolveTeamLogoUrl(null)).toBeNull();
    expect(resolveTeamLogoUrl(undefined)).toBeUndefined();
    expect(resolveTeamLogoUrl('')).toBeNull();
    expect(resolveTeamLogoUrl('   ')).toBeNull();
  });

  it('rewrites an uploaded logo onto the public proxy', () => {
    expect(resolveTeamLogoUrl('/api/public/teams/10/logo?v=1791312582455'))
      .toBe('/api/proxy/public/teams/10/logo?v=1791312582455');
    expect(resolveTeamLogoUrl('/api/public/teams/10/logo'))
      .toBe('/api/proxy/public/teams/10/logo');
    expect(resolveTeamLogoUrl('/api/proxy/public/teams/10/logo?v=2'))
      .toBe('/api/proxy/public/teams/10/logo?v=2');
  });

  it('rewrites absolute API logo URLs onto the same-origin proxy', () => {
    expect(resolveTeamLogoUrl('https://api.internal.example/api/public/teams/10/logo?v=3'))
      .toBe('/api/proxy/public/teams/10/logo?v=3');
    expect(resolveTeamLogoUrl('https://lbssweb-production.up.railway.app/api/public/teams/7/logo'))
      .toBe('/api/proxy/public/teams/7/logo');
    expect(resolveTeamLogoUrl('http://localhost:3002/api/proxy/public/teams/4/logo?v=1'))
      .toBe('/api/proxy/public/teams/4/logo?v=1');
  });

  it('rewrites relative logo paths and leaves other pictures alone', () => {
    expect(resolveTeamLogoUrl('teams/10/logo?v=2')).toBe('/api/proxy/public/teams/10/logo?v=2');
    expect(resolveTeamLogoUrl('/teams/15/logo')).toBe('/api/proxy/public/teams/15/logo');
    expect(resolveTeamLogoUrl('public/teams/8/logo')).toBe('/api/proxy/public/teams/8/logo');
    expect(resolveTeamLogoUrl('api/public/teams/3/logo')).toBe('/api/proxy/public/teams/3/logo');
    expect(resolveTeamLogoUrl('https://cdn.example.com/logos/platone.png'))
      .toBe('https://cdn.example.com/logos/platone.png');
    expect(resolveTeamLogoUrl('//cdn.example.com/logo.png')).toBe('//cdn.example.com/logo.png');
    expect(resolveTeamLogoUrl('/uploads/red.png')).toBe('/uploads/red.png');
    expect(resolveTeamLogoUrl('uploads/red.png')).toBe('/uploads/red.png');
    expect(resolveTeamLogoUrl('data:image/png;base64,aaaa')).toBe('data:image/png;base64,aaaa');
  });
});
