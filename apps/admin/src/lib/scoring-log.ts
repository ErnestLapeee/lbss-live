/** Events that do not end a plate appearance. Keep this aligned with the scorer's batter cursor. */
export const SCORER_NON_AB_EVENTS = new Set([
  'pitch', 'stolen_base', 'caught_stealing', 'picked_off', 'wild_pitch', 'passed_ball',
  'balk', 'advance', 'advance_on_error', 'defensive_indifference',
  'runner_interference', 'appeal_play', 'tagged_out', 'force_out',
  'hit_by_ball', 'missed_base', 'left_base_early', 'left_base_path',
  'offensive_interference', 'passed_runner', 'hesitation',
  'end_half_inning', 'adjust_score', 'illegal_pitch', 'substitution',
  'place_runner_second',
]);

const HALF_BREAK_EVENTS = new Set([
  'end_half_inning', 'adjust_score', 'place_runner_second',
]);

export type LogEvent = {
  id: number;
  eventNumber: number;
  eventType: string;
  eventDetail?: string | null;
  inning: number;
  half: string;
  batterId?: number | null;
  pitcherId?: number | null;
  runnerFirstId?: number | null;
  runnerSecondId?: number | null;
  runnerThirdId?: number | null;
  runnersScored?: number[] | null;
  putoutFielderIds?: number[] | null;
  assistFielderIds?: number[] | null;
  errorFielderIds?: number[] | null;
  runsScored?: number | null;
  rbi?: number | null;
  outsRecorded?: number | null;
  isDeleted?: boolean | null;
};

export type LogPlate = {
  kind: 'pa';
  id: string;
  inning: number;
  half: string;
  batterId: number | null;
  pitches: LogEvent[];
  notes: LogEvent[];
  result: LogEvent | null;
  awayBefore: number;
  homeBefore: number;
};

export type LogNote = {
  kind: 'note';
  id: string;
  event: LogEvent;
  inning: number;
  half: string;
  awayBefore: number;
  homeBefore: number;
};

export type LogGroup = LogPlate | LogNote;
export type LogFilter = 'all' | 'results' | 'pitches' | 'runners' | 'changes';

export function eventsInLogGroup<T extends LogEvent>(group: LogGroup): T[] {
  const events = group.kind === 'note' ? [group.event] :
    [...group.pitches, ...group.notes, ...(group.result ? [group.result] : [])];
  return events.sort((a, b) => a.eventNumber - b.eventNumber) as T[];
}

function searchable(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/_/g, ' ');
}

export function eventMatchesLogFilter(event: LogEvent, filter: LogFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'pitches') return event.eventType === 'pitch';
  if (filter === 'results') return isResult(event.eventType);
  if (filter === 'changes') return event.eventType === 'substitution' || HALF_BREAK_EVENTS.has(event.eventType);
  return SCORER_NON_AB_EVENTS.has(event.eventType) &&
    event.eventType !== 'pitch' && !eventMatchesLogFilter(event, 'changes');
}

export function matchesLogQuery(events: LogEvent[], query: string, playerName: (id: number) => string): boolean {
  const normalized = searchable(query.trim());
  if (!normalized) return true;
  if (/^#?\d+$/.test(normalized)) {
    const number = Number(normalized.replace('#', ''));
    return events.some((event) => event.eventNumber === number);
  }
  const terms = normalized.split(/\s+/).filter(Boolean);
  const contents = searchable(events.map((event) => {
    const ids = [
      event.batterId, event.pitcherId, event.runnerFirstId, event.runnerSecondId, event.runnerThirdId,
      ...(event.runnersScored ?? []), ...(event.putoutFielderIds ?? []),
      ...(event.assistFielderIds ?? []), ...(event.errorFielderIds ?? []),
    ];
    return [
      event.eventType, event.eventDetail,
      event.eventType === 'pitch' ? pitchLabel(event.eventDetail) : '',
      event.eventType === 'pitch' && event.eventDetail === 'called_strike' ? 'looking' : '',
      ...ids.map((id) => id == null ? '' : playerName(id)),
    ].join(' ');
  }).join(' '));
  return terms.every((term) => contents.includes(term));
}

export function normalizeLogHalf(half: string | null | undefined): 'top' | 'bot' {
  const h = String(half ?? '').toLowerCase();
  return h === 'bottom' || h === 'bot' ? 'bot' : 'top';
}

export function pitchMark(detail: string | null | undefined): 'B' | 'L' | 'Sw' | 'S' | 'F' | 'P' {
  const d = String(detail ?? '').toLowerCase();
  if (d === 'ball') return 'B';
  if (d === 'foul' || d.includes('foul')) return 'F';
  if (d === 'called_strike') return 'L';
  if (d === 'swinging_strike') return 'Sw';
  if (d.includes('strike')) return 'S';
  return 'P';
}

export function pitchLabel(detail: string | null | undefined): string {
  if (detail === 'called_strike') return 'Called strike';
  if (detail === 'swinging_strike') return 'Swinging strike';
  const mark = pitchMark(detail);
  if (mark === 'B') return 'Ball';
  if (mark === 'S') return 'Strike';
  if (mark === 'F') return 'Foul';
  return String(detail || 'Pitch').replace(/_/g, ' ');
}

function isResult(eventType: string): boolean {
  return !SCORER_NON_AB_EVENTS.has(eventType);
}

type OpenPlate = {
  inning: number;
  half: string;
  batterId: number | null;
  pitches: LogEvent[];
  notes: LogEvent[];
  awayBefore: number;
  homeBefore: number;
};

export function groupScoringLog(events: LogEvent[]): LogGroup[] {
  const groups: LogGroup[] = [];
  let away = 0;
  let home = 0;
  let open: OpenPlate | null = null;

  const scoreNow = () => ({ awayBefore: away, homeBefore: home });

  const pushPlate = (plate: OpenPlate, result: LogEvent | null) => {
    if (plate.pitches.length === 0 && plate.notes.length === 0 && !result) return;
    groups.push({
      kind: 'pa',
      id: `pa-${result?.id ?? plate.pitches[0]?.id ?? plate.notes[0]?.id ?? groups.length}`,
      inning: plate.inning,
      half: plate.half,
      batterId: result?.batterId ?? plate.batterId,
      pitches: plate.pitches,
      notes: plate.notes,
      result,
      awayBefore: plate.awayBefore,
      homeBefore: plate.homeBefore,
    });
  };

  const flushOpen = () => {
    if (!open) return;
    pushPlate(open, null);
    open = null;
  };

  const sameHalf = (evt: LogEvent, inning: number, half: string) =>
    evt.inning === inning && normalizeLogHalf(evt.half) === normalizeLogHalf(half);

  const pushStandalone = (evt: LogEvent) => {
    groups.push({
      kind: 'note',
      id: `note-${evt.id}`,
      event: evt,
      inning: evt.inning,
      half: evt.half,
      ...scoreNow(),
    });
  };

  const applyRuns = (evt: LogEvent) => {
    if (evt.eventType === 'adjust_score') {
      try {
        const adjustment = JSON.parse(evt.eventDetail || '{}');
        away += Number(adjustment?.awayDelta) || 0;
        home += Number(adjustment?.homeDelta) || 0;
      } catch {
        // Historical malformed score notes do not change the game score.
      }
      return;
    }
    const runs = Number(evt.runsScored) || 0;
    if (!runs) return;
    if (normalizeLogHalf(evt.half) === 'top') away += runs;
    else home += runs;
  };

  for (const evt of events.filter((event) => !event.isDeleted).sort((a, b) => a.eventNumber - b.eventNumber)) {
    if (open && (open.inning !== evt.inning || normalizeLogHalf(open.half) !== normalizeLogHalf(evt.half))) {
      flushOpen();
    }

    if (evt.eventType === 'pitch') {
      if (open && open.batterId != null && evt.batterId != null && open.batterId !== evt.batterId) flushOpen();
      if (!open) {
        open = {
          inning: evt.inning,
          half: evt.half,
          batterId: evt.batterId ?? null,
          pitches: [],
          notes: [],
          ...scoreNow(),
        };
      }
      if (open.batterId == null && evt.batterId != null) open.batterId = evt.batterId;
      open.pitches.push(evt);
      applyRuns(evt);
      continue;
    }

    if (HALF_BREAK_EVENTS.has(evt.eventType)) {
      flushOpen();
      pushStandalone(evt);
      applyRuns(evt);
      continue;
    }

    if (evt.eventType === 'substitution') {
      if (open) open.notes.push(evt);
      else pushStandalone(evt);
      applyRuns(evt);
      continue;
    }

    if (isResult(evt.eventType)) {
      if (open && open.batterId != null && evt.batterId != null && open.batterId !== evt.batterId) flushOpen();
      if (!open) {
        open = {
          inning: evt.inning,
          half: evt.half,
          batterId: evt.batterId ?? null,
          pitches: [],
          notes: [],
          ...scoreNow(),
        };
      }
      pushPlate(open, evt);
      open = null;
      applyRuns(evt);
      continue;
    }

    if (open) open.notes.push(evt);
    else {
      const last = groups[groups.length - 1];
      if (last?.kind === 'pa' && sameHalf(evt, last.inning, last.half)) last.notes.push(evt);
      else pushStandalone(evt);
    }
    applyRuns(evt);
  }

  flushOpen();
  return groups;
}
