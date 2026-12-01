import { describe, expect, it } from 'vitest';
import { fill, halfCompact, halfFull, plural } from './format';
import { parseLocale } from './locale';
import { messages } from './messages';
import { getStatAbbreviationMeaning, STAT_ABBREVIATIONS } from '../stat-abbreviations';

describe('locale', () => {
  it('keeps English as the default', () => {
    expect(parseLocale(undefined)).toBe('en');
    expect(parseLocale('')).toBe('en');
    expect(parseLocale('fr')).toBe('en');
    expect(parseLocale('lv')).toBe('lv');
  });
});

describe('copy helpers', () => {
  it('fills placeholders and builds inning and count labels', () => {
    expect(fill(messages.lv.home.seasonYear, { year: 2026 })).toBe('2026. sezona');
    expect(halfFull('en', 'top', 1)).toBe('Top 1st');
    expect(halfFull('en', 'bot', 11)).toBe('Bottom 11th');
    expect(halfFull('lv', 'top', 1)).toBe('1. ininga augša');
    expect(halfFull('lv', 'bottom', 4)).toBe('4. ininga apakša');
    expect(halfCompact('en', 'top', 3)).toBe('TOP 3');
    expect(halfCompact('lv', 'bot', 3)).toBe('3. ap.');
    expect(plural('en', 1, 'out', 'outs')).toBe('1 out');
    expect(plural('en', 11, 'out', 'outs')).toBe('11 outs');
    expect(plural('lv', 1, 'auts', 'auti')).toBe('1 auts');
    expect(plural('lv', 11, 'auts', 'auti')).toBe('11 auti');
    expect(plural('lv', 21, 'auts', 'auti')).toBe('21 auts');
  });

  it('translates stat tooltips without dropping an English key', () => {
    for (const key of Object.keys(STAT_ABBREVIATIONS)) {
      expect(getStatAbbreviationMeaning(key, undefined, 'lv')).toBeTruthy();
    }
    expect(getStatAbbreviationMeaning('AVG')).toBe('Batting Average');
    expect(getStatAbbreviationMeaning('AVG', undefined, 'lv')).toBe('Vidējais sitiens');
    expect(getStatAbbreviationMeaning('PK', 'fielding', 'lv')).toBe('Aizsargam ieskaitītās noņemšanas');
  });
});
