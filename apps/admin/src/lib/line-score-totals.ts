const HIT_EVENTS = new Set([
  'single',
  'bunt_single',
  'double',
  'ground_rule_double',
  'triple',
  'home_run',
  'inside_park_hr',
]);

const ERROR_EVENTS = new Set(['error', 'sac_bunt_error', 'sac_fly_error']);

export interface LineScoreEvent {
  eventType: string;
  half: string;
  errorsOnPlay?: number | null;
  isDeleted?: boolean;
}

export function lineScoreHitsErrors(events: LineScoreEvent[]): {
  awayHits: number;
  homeHits: number;
  awayErrors: number;
  homeErrors: number;
} {
  let awayHits = 0;
  let homeHits = 0;
  let awayErrors = 0;
  let homeErrors = 0;
  for (const event of events) {
    if (event.isDeleted) continue;
    const top = event.half === 'top' || event.half === 'T';
    if (HIT_EVENTS.has(event.eventType)) {
      if (top) awayHits += 1;
      else homeHits += 1;
    }
    const recorded = Number(event.errorsOnPlay ?? 0);
    const errors = recorded > 0 ? recorded : (ERROR_EVENTS.has(event.eventType) ? 1 : 0);
    if (errors <= 0) continue;
    if (top) homeErrors += errors;
    else awayErrors += errors;
  }
  return { awayHits, homeHits, awayErrors, homeErrors };
}
