import type { LogEvent } from './scoring-log';

export const BATTED_BALL_EVENTS = new Set([
  'single', 'double', 'triple', 'home_run', 'inside_park_hr', 'ground_rule_double',
  'ground_out', 'fly_out', 'line_out', 'pop_out', 'bunt_out', 'bunt_single',
  'sacrifice_fly', 'sacrifice_bunt', 'infield_fly', 'fielders_choice',
  'error', 'sac_bunt_error', 'sac_fly_error',
]);

export interface PitchLine {
  total: number;
  balls: number;
  strikes: number;
  called: number;
  misses: number;
  swings: number;
  takes: number;
  lookingK: number;
  swingingK: number;
}

export type PitchLines = Record<number, PitchLine>;

const onContact = new Set([...BATTED_BALL_EVENTS, 'foul_out', 'caught_foul_tip', 'bunt_foul', 'hit_by_batted_ball']);
const ballResults = new Set(['walk', 'intentional_walk', 'hit_by_pitch', 'catcher_obstruction', 'catcher_interference']);

// A result represents the last pitch of the plate appearance. Older unspecified
// strikes still count toward workload, but tell us nothing about the swing.
export function addPitch(lines: PitchLines, id: number | null | undefined, event: LogEvent) {
  if (id == null) return;
  const line = lines[id] ??= {
    total: 0, balls: 0, strikes: 0, called: 0, misses: 0,
    swings: 0, takes: 0, lookingK: 0, swingingK: 0,
  };
  const type = event.eventType;
  const detail = type === 'pitch' ? event.eventDetail?.toLowerCase() : undefined;
  line.total++;
  if (detail === 'ball' || ballResults.has(type)) line.balls++;
  else line.strikes++;

  if (detail === 'called_strike' || type === 'strikeout_looking') {
    line.takes++;
    line.called++;
    if (type === 'strikeout_looking') line.lookingK++;
  } else if (detail === 'swinging_strike' || type === 'strikeout_swinging') {
    line.swings++;
    line.misses++;
    if (type === 'strikeout_swinging') line.swingingK++;
  } else if (detail === 'foul' || detail === 'in_play' || onContact.has(type)) {
    line.swings++;
  } else if (detail === 'ball' || type === 'walk' || type === 'hit_by_pitch') {
    line.takes++;
  }
}
