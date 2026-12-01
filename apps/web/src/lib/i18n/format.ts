import type { Locale } from './locale';
import type { Messages } from './messages';

export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => (vars[key] == null ? '' : String(vars[key])));
}

/** English uses singular only for 1. Latvian uses singular for 1, 21, 31… but not 11. */
export function plural(locale: Locale, n: number, one: string, many: string): string {
  const abs = Math.abs(Math.trunc(n));
  const useOne = locale === 'lv' ? abs % 10 === 1 && abs % 100 !== 11 : n === 1;
  return `${n} ${useOne ? one : many}`;
}

function ordinalEn(inning: number): string {
  if (inning % 100 >= 11 && inning % 100 <= 13) return `${inning}th`;
  const suffix = inning % 10 === 1 ? 'st' : inning % 10 === 2 ? 'nd' : inning % 10 === 3 ? 'rd' : 'th';
  return `${inning}${suffix}`;
}

function isBottom(half: string): boolean {
  return half === 'bot' || half === 'bottom' || half === 'BOT';
}

export function halfFull(locale: Locale, half: string, inning: number): string {
  if (locale === 'lv') {
    return isBottom(half) ? `${inning}. ininga apakša` : `${inning}. ininga augša`;
  }
  return `${isBottom(half) ? 'Bottom' : 'Top'} ${ordinalEn(inning)}`;
}

export function halfCompact(locale: Locale, half: string, inning: number): string {
  if (locale === 'lv') {
    return isBottom(half) ? `${inning}. ap.` : `${inning}. aug.`;
  }
  return `${isBottom(half) ? 'BOT' : 'TOP'} ${inning}`;
}

const COLUMN_KEYS = {
  Player: 'player',
  Team: 'team',
  Season: 'season',
  Pos: 'pos',
  Pitcher: 'pitcher',
  Split: 'split',
  Count: 'count',
  Reached: 'reached',
  Date: 'date',
  Opp: 'opponent',
  TH: 'throws',
  TOTAL: 'total',
  'Full Count': 'fullCount',
} as const;

export function columnLabel(m: Messages, label: string): string {
  const key = COLUMN_KEYS[label as keyof typeof COLUMN_KEYS];
  return key ? m.columns[key] : label;
}

export function leaderLabel(m: Messages, key: string, fallback: string): string {
  if (Object.prototype.hasOwnProperty.call(m.leaders, key)) {
    return m.leaders[key as keyof Messages['leaders']];
  }
  return fallback;
}
