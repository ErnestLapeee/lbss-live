import { EVENT_TYPE_LABELS } from '@lbss/shared';
import { normalizeLogHalf, type LogEvent } from './scoring-log.js';

type PlayerId = number | null;
export const baseFields = [
  ['runnerFirstId', 'First base'],
  ['runnerSecondId', 'Second base'],
  ['runnerThirdId', 'Third base'],
] as const;
export const creditFields = [
  ['putoutFielderIds', 'Putouts'],
  ['assistFielderIds', 'Assists'],
  ['errorFielderIds', 'Errors'],
] as const;

export type PlayDraft = {
  inning: number;
  half: 'top' | 'bot';
  eventType: string;
  eventDetail: string | null;
  batterId: PlayerId;
  batterSide: string | null;
  pitcherId: PlayerId;
  balls: number;
  strikes: number;
  outsRecorded: number;
  rbi: number;
  runsScored: number;
  runnersScored: number[];
  runnerScoredReasons: string[];
  runnerFirstId: PlayerId;
  runnerSecondId: PlayerId;
  runnerThirdId: PlayerId;
  errorsOnPlay: number;
  fieldingSequence: string | null;
  putoutFielderIds: number[];
  assistFielderIds: number[];
  errorFielderIds: number[];
  pitchCount: number | null;
  pitchSequence: string | null;
  hitType: string | null;
  hitHardness: string | null;
  hitLocationX: string | null;
  hitLocationY: string | null;
};

export type EditablePlay = LogEvent & Partial<Omit<PlayDraft, keyof LogEvent>>;

export function makePlayDraft(event: EditablePlay): PlayDraft {
  return {
    inning: event.inning,
    half: normalizeLogHalf(event.half),
    eventType: event.eventType,
    eventDetail: event.eventDetail ?? null,
    batterId: event.batterId ?? null,
    batterSide: event.batterSide ?? null,
    pitcherId: event.pitcherId ?? null,
    balls: event.balls ?? 0,
    strikes: event.strikes ?? 0,
    outsRecorded: event.outsRecorded ?? 0,
    rbi: event.rbi ?? 0,
    runsScored: event.runsScored ?? 0,
    runnersScored: event.runnersScored ?? [],
    runnerScoredReasons: event.runnerScoredReasons ?? [],
    runnerFirstId: event.runnerFirstId ?? null,
    runnerSecondId: event.runnerSecondId ?? null,
    runnerThirdId: event.runnerThirdId ?? null,
    errorsOnPlay: event.errorsOnPlay ?? 0,
    fieldingSequence: event.fieldingSequence ?? null,
    putoutFielderIds: event.putoutFielderIds ?? [],
    assistFielderIds: event.assistFielderIds ?? [],
    errorFielderIds: event.errorFielderIds ?? [],
    pitchCount: event.pitchCount ?? null,
    pitchSequence: event.pitchSequence ?? null,
    hitType: event.hitType ?? null,
    hitHardness: event.hitHardness ?? null,
    hitLocationX: event.hitLocationX ?? null,
    hitLocationY: event.hitLocationY ?? null,
  };
}

export function displayEventType(type: string): string {
  return EVENT_TYPE_LABELS[type] ?? type.replace(/_/g, ' ');
}

export type EditSection = 'Play' | 'Runners' | 'Fielding' | 'Details';

const fieldsBySection: Record<Exclude<EditSection, 'Details'>, (keyof PlayDraft)[]> = {
  Play: ['eventType', 'batterId', 'pitcherId', 'outsRecorded'],
  Runners: [...baseFields.map(([key]) => key), 'runsScored', 'rbi', 'runnersScored', 'runnerScoredReasons'],
  Fielding: [...creditFields.map(([key]) => key), 'fieldingSequence', 'errorsOnPlay'],
};

const reviewLabels: Partial<Record<keyof PlayDraft, string>> = {
  eventType: 'Play result', eventDetail: 'Play description', batterId: 'Batter', pitcherId: 'Pitcher',
  outsRecorded: 'Outs on play', runnersScored: 'Runners who scored', runnerScoredReasons: 'Scoring reasons',
  rbi: 'RBI', hitLocationX: 'Hit location X', hitLocationY: 'Hit location Y',
  ...Object.fromEntries(baseFields), ...Object.fromEntries(creditFields),
};

export function summarizePlayChanges(original: PlayDraft, draft: PlayDraft, playerName: (id: number) => string) {
  function format(key: keyof PlayDraft, play: PlayDraft): string {
    const value = play[key];
    if (key === 'eventType') return displayEventType(play.eventType);
    if (key === 'eventDetail' && original.eventType === 'adjust_score') {
      const { awayDelta, homeDelta } = readScoreAdjustment(play.eventDetail);
      return `Away ${awayDelta > 0 ? '+' : ''}${awayDelta} · Home ${homeDelta > 0 ? '+' : ''}${homeDelta}`;
    }
    if (key === 'half') return value === 'top' ? 'Top' : 'Bottom';
    if (value == null || value === '') return '—';
    if (Array.isArray(value)) return value.map((v) => typeof v === 'number' ? playerName(v) : v.replace(/_/g, ' ')).join(', ') || '—';
    if (typeof value === 'number' && key.endsWith('Id')) return playerName(value);
    return String(value);
  }
  return (Object.keys(changedPlayFields(original, draft)) as (keyof PlayDraft)[]).map((key) => {
    const affectsPitch = key === 'eventDetail' && original.eventType === 'pitch';
    const affectsScore = key === 'eventDetail' && original.eventType === 'adjust_score';
    const section: EditSection = affectsPitch || affectsScore || fieldsBySection.Play.includes(key) ? 'Play'
      : fieldsBySection.Runners.includes(key) ? 'Runners' : fieldsBySection.Fielding.includes(key) ? 'Fielding' : 'Details';
    const label = affectsPitch ? 'Pitch result' : affectsScore ? 'Score adjustment'
      : reviewLabels[key] ?? `${key[0].toUpperCase()}${key.slice(1).replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)}`;
    return { key, section, label, before: format(key, original), after: format(key, draft) };
  });
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || (Array.isArray(a) && Array.isArray(b) &&
    a.length === b.length && a.every((value, i) => value === b[i]));
}

/** Leave unrelated fields and incomplete historical credits exactly as recorded. */
export function changedPlayFields(original: PlayDraft, draft: PlayDraft): Partial<PlayDraft> {
  return Object.fromEntries(
    (Object.keys(original) as (keyof PlayDraft)[])
      .filter((key) => !sameValue(original[key], draft[key]))
      .map((key) => [key, draft[key]]),
  );
}

/** Changing scorer attribution also changes the credited run total, as one operation. */
export function setPlayScorers(draft: PlayDraft, ids: number[]): PlayDraft {
  const reasonById = new Map(draft.runnersScored.map((id, i) => [id, draft.runnerScoredReasons[i] || 'on_play']));
  return {
    ...draft,
    runnersScored: ids,
    runsScored: ids.length,
    runnerScoredReasons: ids.map((id) => reasonById.get(id) ?? 'on_play'),
  };
}

export function setScorerReason(draft: PlayDraft, index: number, reason: string): PlayDraft {
  return {
    ...draft,
    runnerScoredReasons: draft.runnersScored.map((_, i) => i === index ? reason : (draft.runnerScoredReasons[i] || 'on_play')),
  };
}

/** Replace an automatically generated outcome, preserving the runner notes after it. */
export function changePlayOutcome(draft: PlayDraft, type: string, batterName: string): PlayDraft {
  const detail = draft.eventDetail;
  const label = displayEventType(type);
  const previous = displayEventType(draft.eventType).toLowerCase();
  const raw = draft.eventType.replace(/_/g, ' ');
  const prefix = batterName ? `${batterName}: ` : '';
  const body = detail?.startsWith(prefix) ? detail.slice(prefix.length) : detail;
  const lower = body?.toLowerCase();
  const oldLabel = [previous, raw].find((text) => lower?.startsWith(text) &&
    (lower.length === text.length || /^[\s.,:;()–-]/.test(lower.slice(text.length))));
  const nextDetail = oldLabel && body
    ? `${detail?.startsWith(prefix) ? prefix : ''}${label}${body.slice(oldLabel.length)}`
    : detail;
  return { ...draft, eventType: type, eventDetail: nextDetail };
}

export function readScoreAdjustment(detail: string | null | undefined): { awayDelta: number; homeDelta: number } {
  try {
    const value = JSON.parse(detail || '{}');
    return { awayDelta: Number(value?.awayDelta) || 0, homeDelta: Number(value?.homeDelta) || 0 };
  } catch {
    return { awayDelta: 0, homeDelta: 0 };
  }
}

export function validatePlayDraft(draft: PlayDraft, patch: Partial<PlayDraft>): string | null {
  if ('inning' in patch && (!Number.isInteger(draft.inning) || draft.inning < 1)) return 'Enter a positive inning number.';
  if ('outsRecorded' in patch && (!Number.isInteger(draft.outsRecorded) || draft.outsRecorded < 0 || draft.outsRecorded > 3)) {
    return 'Outs on this play must be between 0 and 3.';
  }
  if ('balls' in patch && (!Number.isInteger(draft.balls) || draft.balls < 0 || draft.balls > 3)) return 'Balls must be between 0 and 3.';
  if ('strikes' in patch && (!Number.isInteger(draft.strikes) || draft.strikes < 0 || draft.strikes > 2)) return 'Strikes must be between 0 and 2.';
  if (('rbi' in patch || 'runsScored' in patch) && (!Number.isInteger(draft.rbi) || draft.rbi < 0 || draft.rbi > draft.runsScored)) {
    return 'RBI must be between zero and the runs scored on this play.';
  }
  if (('eventType' in patch || 'outsRecorded' in patch) && draft.eventType === 'double_play' && draft.outsRecorded !== 2) return 'A double play needs two outs.';
  if (('eventType' in patch || 'outsRecorded' in patch) && draft.eventType === 'triple_play' && draft.outsRecorded !== 3) return 'A triple play needs three outs.';
  const basesChanged = baseFields.some(([key]) => key in patch);
  if (basesChanged || 'runnersScored' in patch) {
    const runners = baseFields.map(([key]) => draft[key]).filter((id) => id != null);
    if (basesChanged && new Set(runners).size !== runners.length) return 'A runner can only be on one base after a play.';
    if (runners.some((id) => draft.runnersScored.includes(id))) return 'A runner who scored cannot still be on base after the play.';
  }
  for (const key of ['errorsOnPlay', 'pitchCount'] as const) {
    const value = draft[key];
    if (key in patch && value != null && (!Number.isInteger(value) || value < 0)) return 'Errors and pitch totals must be non-negative whole numbers.';
  }
  if (draft.eventType === 'adjust_score' && 'eventDetail' in patch) {
    const { awayDelta, homeDelta } = readScoreAdjustment(draft.eventDetail);
    if (!Number.isInteger(awayDelta) || !Number.isInteger(homeDelta)) return 'Score adjustments must be whole numbers.';
    if (!awayDelta && !homeDelta) return 'Enter a score change, or remove this adjustment from the log.';
  }
  return null;
}
