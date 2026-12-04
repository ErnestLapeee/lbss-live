import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../../public/obs/scoreboard.html', import.meta.url), 'utf8');
const start = source.indexOf('function broadcastAbbr');
const end = source.indexOf('function paintSub');
const api = runInNewContext(
  `${source.slice(start, end)}\n({ broadcastAbbr, batterLine, pitcherLine })`,
) as {
  broadcastAbbr: (value: string) => string;
  batterLine: (data: Record<string, unknown>) => string;
  pitcherLine: (data: Record<string, unknown>) => string;
};

describe('broadcast team labels', () => {
  it('keeps a short name that already fits', () => {
    expect(api.broadcastAbbr('PIT')).toBe('PIT');
    expect(api.broadcastAbbr('CHW')).toBe('CHW');
    expect(api.broadcastAbbr('Away Club')).toBe('Away Club');
    expect(api.broadcastAbbr('  RIG  ')).toBe('RIG');
  });

  it('turns long youth names into a full label with no ellipsis', () => {
    expect(api.broadcastAbbr('Red Bulls U11')).toBe('Red Bulls');
    expect(api.broadcastAbbr('Platone/BA U11')).toBe('Platone/BA');
    expect(api.broadcastAbbr('Red Bulls U-11')).toBe('Red Bulls');
    expect(api.broadcastAbbr('Something 11U')).toBe('Something');
    expect(api.broadcastAbbr('Team 11U')).toBe('Team 11U');
    for (const name of ['Red Bulls U11', 'Platone/BA U11', 'International Baseball Club']) {
      expect(api.broadcastAbbr(name)).not.toContain('...');
      expect(api.broadcastAbbr(name).length).toBeLessThanOrEqual(10);
    }
  });

  it('trims a long multi-word name and initials a name whose first word is too long', () => {
    expect(api.broadcastAbbr('Rigas Lauvas')).toBe('Rigas');
    expect(api.broadcastAbbr('New York Mets')).toBe('New York');
    expect(api.broadcastAbbr('International Baseball Club')).toBe('IBC');
    expect(api.broadcastAbbr('ABCDEFGHIJKLM')).toBe('ABCDEFGHIJ');
  });
});

describe('scorebug type', () => {
  it('keeps the full cap height of the names and scores', () => {
    const abbr = source.slice(source.indexOf('.abbr {'), source.indexOf('.score {'));
    const score = source.slice(source.indexOf('.score {'), source.indexOf('.sub {'));
    const sub = source.slice(source.indexOf('.sub {'), source.indexOf('.situation {'));
    const uiSans = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';
    expect(source).not.toContain('fonts.googleapis.com');
    expect(source).not.toContain('@font-face');
    expect(source).not.toContain('.woff2');
    expect(source).not.toContain('Bebas Neue');
    expect(source).not.toContain('Montserrat');
    expect(source).not.toContain('font-family: Anton');
    expect(source).toMatch(/\.abbr,\s*\.score,\s*\.count,\s*\.inning\s*\{[^}]*font-family:\s*"Segoe UI", "Helvetica Neue", Arial, sans-serif/);
    expect(source).toMatch(/\.abbr,\s*\.score,\s*\.count,\s*\.inning\s*\{[^}]*font-weight:\s*800/);
    expect(sub).toContain(`font-family: ${uiSans}`);
    expect(abbr).toContain('font-size: 24px');
    expect(sub).toContain('font-size: 11px');
    for (const block of [abbr, score]) {
      expect(block).not.toMatch(/overflow:\s*hidden/);
      const line = block.match(/line-height:\s*([0-9.]+)/);
      expect(line).toBeTruthy();
      expect(Number(line?.[1])).toBeGreaterThanOrEqual(1);
    }
    expect(sub).not.toMatch(/overflow:\s*hidden/);
  });
});

describe('scorebug secondary lines', () => {
  it('prints the pitcher as NAME P: count', () => {
    expect(api.pitcherLine({ pitcherName: 'Chandler', pitchCount: 7, status: 'live' })).toBe('Chandler P: 7');
    expect(api.pitcherLine({ pitcherName: 'b b', pitchCount: 2, status: 'live' })).toBe('b b P: 2');
    expect(api.pitcherLine({ pitcherName: 'Chandler', pitchCount: 7, status: 'final' })).toBe('');
  });

  it('omits a one-letter batter fragment and keeps a fuller name', () => {
    expect(api.batterLine({
      batterName: 'b', batterOrder: 1, batterAvg: null, status: 'live',
    })).toBe('');
    expect(api.batterLine({
      batterName: 'b b', batterOrder: 1, batterAvg: null, status: 'live',
    })).toBe('1.b b');
    expect(api.batterLine({
      batterName: 'b b', batterOrder: 1, batterAvg: '.268', status: 'live',
    })).toBe('1.b b .268');
    expect(api.batterLine({
      batterName: 'b b', batterOrder: 1, batterAvg: '.000', status: 'live',
    })).toBe('1.b b .000');
    expect(api.batterLine({
      batterName: 'Antonacci', batterOrder: 1, batterAvg: '.268', status: 'live',
    })).toBe('1.Antonacci .268');
    expect(api.batterLine({
      batterName: 'Antonacci', batterOrder: 1, batterAvg: '0.268', status: 'live',
    })).toBe('1.Antonacci .268');
    expect(api.batterLine({
      batterName: 'Antonacci', batterOrder: 1, batterAvg: null, status: 'live',
    })).toBe('1.Antonacci');
    expect(api.batterLine({
      batterName: 'Antonacci', batterOrder: 1, batterAvg: '.268', status: 'final',
    })).toBe('');
  });
});
