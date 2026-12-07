type StatValue = number | string | boolean | null;
type ParsedStat = { ok: true; value: StatValue } | { ok: false; message: string };

export function parseManualStatValue(field: string, value: unknown): ParsedStat {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  if (field === 'innings' || field === 'inningsPitched') {
    // Baseball's fractional digit counts outs, not tenths of an inning.
    const digits = field === 'innings' ? 3 : 4;
    const match = /^(\d+)(?:\.([012]))?$/.exec(text);
    if (!match || Number(match[1]) >= 10 ** digits) {
      return { ok: false, message: 'Enter innings as a whole number or with .1 / .2 for outs (e.g. 4.2).' };
    }
    return { ok: true, value: `${Number(match[1])}.${match[2] ?? '0'}` };
  }
  if (field === 'decision') {
    if (value === null || value === '') return { ok: true, value: null };
    if (['W', 'L', 'S', 'H'].includes(text)) return { ok: true, value: text };
    return { ok: false, message: 'Choose a win, loss, save, hold, or no decision.' };
  }
  if (field === 'isStarter') {
    return typeof value === 'boolean' ? { ok: true, value } : { ok: false, message: 'Choose starter or reliever.' };
  }
  const optional = ['position', 'pitchesThrown', 'gameScore'].includes(field);
  if (optional && (value === null || value === '')) return { ok: true, value: null };
  const number = Number(text);
  if (!(field === 'gameScore' ? /^-?\d+$/ : /^\d+$/).test(text) ||
      number < -2147483648 || number > 2147483647) {
    return { ok: false, message: field === 'gameScore' ? 'Enter a whole number.' : 'Enter a non-negative whole number.' };
  }
  return { ok: true, value: number };
}
