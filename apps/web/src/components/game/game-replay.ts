import { applyEvent, initialGameState, isRunnerOnlyEvent, type GameEvent, type GameState } from '@lbss/shared';
import { formatPlayByPlay, type PlayInput } from '@/lib/format-play';
import { batterBoxPoint, FIELD_LANDMARKS, FIELDER_SPOTS, HOME_PLATE } from '@/components/stats/ballpark-3d';
import {
  buildTrajectory3D,
  fieldToWorld,
  resultColor,
  sprayResult,
  type TrajectoryKind,
  type WorldPoint,
} from '@/components/stats/spray-chart-geometry';
import {
  buildDefenseBook,
  diffDefense,
  parseFieldingSequence,
  planCaughtStealing,
  planFielding,
  scalePlan,
  type DefenseBook,
  type FielderCue,
  type FielderMove,
  type ReplayDefenseContext,
  type ReplayLineupPlayer,
  type ThrowCue,
} from './game-replay-fielding';

export type { FielderCue, FielderMove, ReplayLineupPlayer, ThrowCue, ReplayDefenseContext };

export interface ReplaySource {
  id: number;
  eventNumber: number;
  eventType: string;
  inning: number;
  half: string;
  batterId: number | null;
  batterName: string | null;
  pitcherName?: string | null;
  eventDetail: string | null;
  fieldingSequence: string | null;
  rbi?: number;
  runsScored: number;
  outsRecorded: number;
  runnerFirstId: number | null;
  runnerSecondId: number | null;
  runnerThirdId: number | null;
  runnerFirstName?: string | null;
  runnerSecondName?: string | null;
  runnerThirdName?: string | null;
  runnersScored: number[];
  runnersScoredNames?: string[];
  balls?: number;
  strikes?: number;
  hitType?: string | null;
  hitHardness?: string | null;
  hitLocationX?: number | string | null;
  hitLocationY?: number | string | null;
  /** Batting hand when the roster has one: L, R, or S. */
  batterBats?: string | null;
  isDeleted?: boolean;
}

export type BallCue =
  | { type: 'hidden' }
  | { type: 'pitch'; points: WorldPoint[] }
  | {
      type: 'path';
      /** Air path. The same points `buildTrajectory3D` returns for this landing and type. */
      points: WorldPoint[];
      /** Straight track on the ground. Ground balls are drawn from this, as on the spray chart. */
      ground: WorldPoint[];
      kind: TrajectoryKind;
      color: string;
      marker: boolean;
      /** Field drawing coordinate the baseball is aimed at. */
      field: { x: number; y: number };
      landing: WorldPoint | null;
      hitType: string | null;
      hitHardness: string | null;
    };

export interface Occupant {
  id: number;
  name: string;
}

type Bag = 'first' | 'second' | 'third';
type Stand = 'home' | Bag;

export interface Bases {
  first: Occupant | null;
  second: Occupant | null;
  third: Occupant | null;
}

export interface RunnerCue {
  id: number;
  name: string;
  action: 'run' | 'score' | 'fade' | 'place' | 'out';
  points: WorldPoint[];
  steps: number;
  /**
   * Seconds this runner spends moving. They hold the last point after this,
   * even when the beat keeps going for someone on a longer path.
   */
  seconds: number;
  /** Base an out runner was trying to reach. The path stops short of it. */
  goal?: Stand;
  /** Beat progress when the throw arrives and the out runner is still short. */
  retireAt?: number;
}

export interface BatterCue {
  id: number;
  name: string;
  /** L, R, or S. A missing hand uses the right-handed box. */
  bats: string | null;
}

export type ReplaySituation = Pick<GameState, 'homeScore' | 'awayScore' | 'inning' | 'half' | 'outs' | 'balls' | 'strikes' | 'bases'>;

export interface ReplayBeat {
  eventId: number;
  caption: string;
  situation: { before: ReplaySituation; after: ReplaySituation };
  /** Seconds of motion. Progress is 1 once this elapses; `duration` adds a short hold. */
  motion: number;
  duration: number;
  ball: BallCue;
  runners: RunnerCue[];
  basesBefore: Bases;
  basesAfter: Bases;
  /** The hitter standing in the box. Null when this beat has no plate appearance. */
  batter: BatterCue | null;
  /** Pitches and baserunning plays leave the hitter in the box. The result of the at-bat does not. */
  batterStays: boolean;
  /** Defense on the field at the end of this beat. */
  fielders: FielderCue[];
  /** Defenders who move, fade, or enter. Everyone else stays at `fielders`. */
  fielderMoves: FielderMove[];
  /** Throws after the batted ball arrives. Empty when the sequence names no throw. */
  throws: ThrowCue[];
  /**
   * Progress at which a batted ball reaches its spot.
   * Throws, when there are any, run after this. 1 when the ball path is the whole beat.
   */
  ballArrival: number;
}

type UnscoredBeat = Omit<ReplayBeat, 'situation'>;

export interface ReplayPlay {
  id: string;
  inning: number;
  half: 'top' | 'bot';
  title: string;
  eventIds: number[];
  beats: ReplayBeat[];
}

export interface ReplayScript {
  plays: ReplayPlay[];
  playIdByEventId: Map<number, string>;
}

const CONTACT = new Set([
  'single', 'bunt_single', 'double', 'ground_rule_double', 'triple', 'home_run', 'inside_park_hr',
  'ground_out', 'fly_out', 'line_out', 'pop_out', 'foul_out', 'bunt_out', 'infield_fly',
  'sacrifice_fly', 'sacrifice_bunt', 'fielders_choice', 'double_play', 'triple_play',
  'error', 'sac_bunt_error', 'sac_fly_error',
  'hit_by_batted_ball', 'fan_interference',
]);

const STRIKEOUTS = new Set([
  'strikeout', 'strikeout_swinging', 'strikeout_looking',
  'caught_foul_tip', 'bunt_foul', 'dropped_third_strike_out',
]);

const EMPTY: Bases = { first: null, second: null, third: null };

/** Straight delivery from the rubber to the plate. No sideways break — pitch location is not recorded. */
export function pitchDelivery(): WorldPoint[] {
  const points: WorldPoint[] = [];
  const startY = FIELD_LANDMARKS.rubber.y;
  const endY = 176;
  const samples = 28;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const y = startY + (endY - startY) * t;
    const height = i === 0 || i === samples ? 0.02 : Math.sin(Math.PI * t) * 0.26;
    points.push(fieldToWorld(150, y, height));
  }
  return points;
}

const PITCH_POINTS = pitchDelivery();

export function firstFielder(sequence: string | null | undefined): number | null {
  return parseFieldingSequence(sequence)[0]?.position ?? null;
}

export function buildReplayScript(events: ReplaySource[], context?: ReplayDefenseContext): ReplayScript {
  const ordered = events
    .filter((event) => !event.isDeleted && event.eventType)
    .slice()
    .sort((a, b) => a.eventNumber - b.eventNumber || a.id - b.id);

  const names = new Map<number, string>();
  let state = initialGameState();
  const plays: ReplayPlay[] = [];
  const playIdByEventId = new Map<number, string>();
  const defense = buildDefenseBook(ordered, context);
  let open: { events: ReplaySource[]; beats: ReplayBeat[]; inning: number; half: string } | null = null;
  let atBat: BatterCue | null = null;

  const closeOpen = () => {
    if (!open || open.events.length === 0) {
      open = null;
      return;
    }
    const anchor = [...open.events].reverse().find((event) => event.eventType !== 'pitch') ?? open.events[0]!;
    const pitchesOnly = open.events.every((event) => event.eventType === 'pitch');
    const title = pitchesOnly
      ? `${nameOf(open.events[0]?.batterName) || 'Batter'} at bat`
      : formatPlayByPlay(toPlayInput(anchor)).title;
    const id = `play-${open.events[0]!.id}`;
    plays.push({
      id,
      inning: open.inning,
      half: normalizeHalf(open.half),
      title,
      eventIds: open.events.map((event) => event.id),
      beats: open.beats,
    });
    for (const event of open.events) playIdByEventId.set(event.id, id);
    open = null;
  };

  const pushSolo = (event: ReplaySource, beat: ReplayBeat) => {
    const id = `play-${event.id}`;
    plays.push({
      id,
      inning: event.inning,
      half: normalizeHalf(event.half),
      title: beat.caption,
      eventIds: [event.id],
      beats: [beat],
    });
    playIdByEventId.set(event.id, id);
  };

  for (const event of ordered) {
    rememberNames(event, names);
    if (event.eventType === 'end_half_inning') {
      closeOpen();
      atBat = null;
      state = applyEvent(state, asEngineEvent(event));
      continue;
    }
    if (open && (open.inning !== event.inning || normalizeHalf(open.half) !== normalizeHalf(event.half))) {
      closeOpen();
      atBat = null;
    }
    const keepsBatter = isRunnerOnlyEvent(event.eventType)
      || event.eventType === 'substitution'
      || event.eventType === 'adjust_score'
      || event.eventType === 'place_runner_second';
    if (!keepsBatter && event.batterId != null) {
      atBat = batterCue(event, names, atBat);
    }

    const previousState = state;
    const before = basesFromIds(state.bases, names);
    const halfBefore = state.half;
    const inningBefore = state.inning;
    state = applyEvent(state, asEngineEvent(event));
    const halfEnded = state.half !== halfBefore || state.inning !== inningBefore;
    const record = (beat: UnscoredBeat): ReplayBeat => ({
      ...finishBeat(beat, event, defense),
      situation: { before: replaySituation(previousState), after: replaySituation(state) },
    });

    if (event.eventType === 'pitch') {
      if (!open) open = { events: [], beats: [], inning: event.inning, half: event.half };
      open.events.push(event);
      open.beats.push(record(makeBeat(event.id, pitchCaption(event.eventDetail), { type: 'pitch', points: PITCH_POINTS }, [], before, before, null, atBat, true)));
      continue;
    }

    if (event.eventType === 'substitution' || event.eventType === 'adjust_score' || event.eventType === 'place_runner_second') {
      closeOpen();
      const after = basesFromIds(state.bases, names);
      const runners = event.eventType === 'adjust_score'
        ? []
        : diffRunners(before, after, [], null, names, false, event.eventType, event.batterBats);
      pushSolo(event, record(makeBeat(event.id, formatPlayByPlay(toPlayInput(event)).title, { type: 'hidden' }, runners, before, after, null, null, true)));
      continue;
    }

    if (isRunnerOnlyEvent(event.eventType)) {
      const snapshot = snapshotBases(event, names);
      const runners = diffRunners(before, snapshot, event.runnersScored ?? [], null, names, halfEnded, event.eventType, event.batterBats);
      const beat = record(makeBeat(
        event.id,
        formatPlayByPlay(toPlayInput(event)).title,
        { type: 'hidden' },
        runners,
        before,
        halfEnded ? EMPTY : snapshot,
        null,
        atBat,
        true,
      ));
      if (open) {
        open.events.push(event);
        open.beats.push(beat);
      } else {
        pushSolo(event, beat);
      }
      continue;
    }

    if (!open) open = { events: [], beats: [], inning: event.inning, half: event.half };
    const hadPitches = open.events.some((item) => item.eventType === 'pitch');
    open.events.push(event);
    open.beats.push(record(resultBeat(event, before, halfEnded, names, hadPitches, atBat)));
    closeOpen();
  }
  closeOpen();

  return { plays, playIdByEventId };
}

function replaySituation({ homeScore, awayScore, inning, half, outs, balls, strikes, bases }: GameState): ReplaySituation {
  return { homeScore, awayScore, inning, half, outs, balls, strikes, bases };
}

function batterCue(event: ReplaySource, names: Map<number, string>, previous: BatterCue | null): BatterCue {
  const id = event.batterId ?? previous?.id ?? 0;
  return {
    id,
    name: names.get(id) || event.batterName?.trim() || previous?.name || 'Batter',
    bats: event.batterBats ?? (previous?.id === id ? previous.bats : null),
  };
}

function resultBeat(event: ReplaySource, before: Bases, halfEnded: boolean, names: Map<number, string>, hadPitches: boolean, batter: BatterCue | null): UnscoredBeat {
  const title = formatPlayByPlay(toPlayInput(event)).title;
  const snapshot = snapshotBases(event, names);
  const runners = diffRunners(before, snapshot, event.runnersScored ?? [], event.batterId, names, halfEnded, event.eventType, event.batterBats);
  const basesAfter = halfEnded ? EMPTY : snapshot;
  let ball: BallCue = { type: 'hidden' };
  const x = finite(event.hitLocationX);
  const y = finite(event.hitLocationY);

  const chain = parseFieldingSequence(event.fieldingSequence, event.eventType);
  if (CONTACT.has(event.eventType) && x != null && y != null) {
    ball = ballTo(x, y, event.hitType ?? null, event.hitHardness ?? null, true, event.eventType);
  } else if (CONTACT.has(event.eventType) || chain.some((step) => step.role === 'error')) {
    const fielder = chain[0]?.position ?? firstFielder(event.fieldingSequence);
    const spot = fielder != null ? FIELDER_SPOTS[fielder] : undefined;
    if (spot) {
      const front = inFrontOf(spot);
      ball = ballTo(front.x, front.y, event.hitType ?? null, event.hitHardness ?? null, false, event.eventType);
    }
  } else if (!hadPitches && event.eventType === 'hit_by_pitch') {
    ball = { type: 'pitch', points: PITCH_POINTS };
  } else if (!hadPitches && STRIKEOUTS.has(event.eventType) && !isAutomaticOut(event.eventDetail)) {
    ball = { type: 'pitch', points: PITCH_POINTS };
  }

  if (ball.type === 'path' && chain.some((step) => step.role === 'error')) {
    ball = { ...ball, color: resultColor('error') };
  }

  return makeBeat(event.id, title, ball, runners, before, basesAfter, event.hitType ?? null, batter, false);
}

function finishBeat(beat: UnscoredBeat, event: ReplaySource, defense: DefenseBook): UnscoredBeat {
  const fielders = defense.fieldersAt(event.id, event.half);
  const subMoves = event.eventType === 'substitution'
    ? diffDefense(defense.fieldersBefore(event.id, event.half), fielders)
    : [];
  const x = finite(event.hitLocationX);
  const y = finite(event.hitLocationY);
  const landing = x != null && y != null
    ? { x, y }
    : beat.ball.type === 'path'
      ? beat.ball.field
      : null;
  const flightSec = beat.ball.type === 'path' ? flightSeconds(beat.ball.hitType) : 0;
  const plan = subMoves.length > 0
    ? null
    : planFielding({
      eventType: event.eventType,
      fieldingSequence: event.fieldingSequence,
      landing,
      batted: beat.ball.type === 'path',
      flightSec,
      fielders,
    });
  const caughtGoal = event.eventType === 'caught_stealing'
    ? (beat.runners.find((runner) => runner.action === 'out')?.goal ?? null)
    : null;
  const caught = caughtGoal ? planCaughtStealing(caughtGoal, fielders) : null;
  const fieldingEnd = subMoves.length > 0 ? 1.05 : Math.max(plan?.endSec ?? 0, caught?.endSec ?? 0);
  const motion = Math.max(beat.motion, fieldingEnd);
  // Fielders keep the planned clock. Stretching a no-throw chase out to the
  // runner motion would send them after the ball for an entire home-run trot.
  const scaled = plan ? scalePlan(plan, motion) : null;
  const caughtScaled = caught && (!scaled || scaled.throws.length === 0) ? scalePlan(caught, motion) : null;
  const subScaled = subMoves.length > 0
    ? scalePlan({ moves: subMoves, throws: [], flightSec: 0, endSec: fieldingEnd }, motion)
    : null;
  const throws = caughtScaled?.throws ?? scaled?.throws ?? [];
  const runners = beat.runners.map((runner) => {
    if (runner.action !== 'out' || !runner.goal) return runner;
    const bag = runner.goal === 'home' ? FIELD_LANDMARKS.home : FIELD_LANDMARKS[runner.goal];
    const world = fieldToWorld(bag.x, bag.y, 0);
    const arriving = throws.find((item) => Math.hypot(item.to.x - world.x, item.to.z - world.z) < 0.45);
    return { ...runner, retireAt: Math.min(0.9, arriving?.end ?? throws.at(-1)?.end ?? 0.78) };
  });
  return {
    ...beat,
    motion,
    duration: motion + 0.55,
    runners,
    fielders,
    fielderMoves: subScaled?.moves ?? [...(scaled?.moves ?? []), ...(caughtScaled?.moves ?? [])],
    throws,
    ballArrival: scaled?.ballArrival
      ?? caughtScaled?.ballArrival
      ?? (flightSec > 0 && motion > 0 ? Math.min(1, flightSec / motion) : 1),
  };
}

/** A spot in front of a fielder, toward home, used only when the scorer did not click a landing. */
function inFrontOf(spot: { x: number; y: number }): { x: number; y: number } {
  const plate = FIELD_LANDMARKS.home;
  const dx = plate.x - spot.x;
  const dy = plate.y - spot.y;
  const dist = Math.hypot(dx, dy) || 1;
  const step = Math.min(28, dist * 0.45);
  return { x: spot.x + (dx / dist) * step, y: spot.y + (dy / dist) * step };
}

function ballTo(
  x: number,
  y: number,
  hitType: string | null,
  hitHardness: string | null,
  marker: boolean,
  eventType: string,
): BallCue {
  const color = resultColor(sprayResult(eventType));
  const trajectory = buildTrajectory3D({ hitLocationX: x, hitLocationY: y, hitType });
  if (trajectory) {
    const landing = trajectory.points[trajectory.points.length - 1] ?? fieldToWorld(x, y, 0);
    return {
      type: 'path',
      points: trajectory.points,
      ground: trajectory.ground,
      kind: trajectory.kind,
      color,
      marker,
      field: { x, y },
      landing: marker ? landing : null,
      hitType,
      hitHardness,
    };
  }
  // No batted-ball type: the spray chart leaves a marker and does not invent an arc.
  // These points only carry the baseball. They are not drawn as a path.
  const points: WorldPoint[] = [];
  const samples = 24;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    points.push(fieldToWorld(
      FIELD_LANDMARKS.home.x + (x - FIELD_LANDMARKS.home.x) * t,
      FIELD_LANDMARKS.home.y + (y - FIELD_LANDMARKS.home.y) * t,
      0.03,
    ));
  }
  const landing = fieldToWorld(x, y, 0);
  points[points.length - 1] = landing;
  return {
    type: 'path',
    points,
    ground: points,
    kind: 'none',
    color,
    marker,
    field: { x, y },
    landing: marker ? landing : null,
    hitType,
    hitHardness,
  };
}

/** One base at a normal run: a single, a steal, or scoring from third. */
const NORMAL_BASE_SECONDS = 2.6;
/** A full trip around the bases, the home-run trot, is slower than a normal run. */
const TROT_BASE_SECONDS = 3.4;
/** A runner retired short of the next bag. */
const OUT_RUNNER_SECONDS = 2.3;
const STILL_RUNNER_SECONDS = 1.1;

function runnerDuration(action: RunnerCue['action'], steps: number): number {
  if (action === 'out') return OUT_RUNNER_SECONDS;
  if (action === 'run' || action === 'score') {
    const perBase = action === 'score' && steps >= 4 ? TROT_BASE_SECONDS : NORMAL_BASE_SECONDS;
    return perBase * Math.max(1, steps);
  }
  return STILL_RUNNER_SECONDS;
}

/**
 * Nearly linear path progress. A short ease only at the start and the end,
 * so the middle of a long path keeps one speed.
 */
export function runnerPace(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  const shoulder = 0.06;
  const cruise = 1 / (1 - 2 * shoulder + (4 * shoulder) / Math.PI);
  const eased = (cruise * 2 * shoulder) / Math.PI;
  if (x <= shoulder) {
    const u = x / shoulder;
    return eased * (1 - Math.cos((Math.PI * u) / 2));
  }
  if (x >= 1 - shoulder) {
    const u = (x - (1 - shoulder)) / shoulder;
    return 1 - eased + eased * (1 - Math.cos((Math.PI * u) / 2));
  }
  return eased + cruise * (x - shoulder);
}

function makeBeat(
  eventId: number,
  caption: string,
  ball: BallCue,
  runners: RunnerCue[],
  basesBefore: Bases,
  basesAfter: Bases,
  hitType: string | null,
  batter: BatterCue | null,
  batterStays: boolean,
): UnscoredBeat {
  const ballSeconds = ball.type === 'pitch' ? 1.05 : ball.type === 'path' ? flightSeconds(hitType) : 0;
  let runnerSeconds = 0;
  for (const runner of runners) {
    runner.seconds = runnerDuration(runner.action, runner.steps);
    runnerSeconds = Math.max(runnerSeconds, runner.seconds);
  }
  let motion = Math.max(ballSeconds, runnerSeconds);
  if (motion < 0.9) motion = ball.type === 'hidden' && runners.length === 0 ? 1.8 : 1.1;
  return {
    eventId,
    caption,
    motion,
    duration: motion + 0.55,
    ball,
    runners,
    basesBefore,
    basesAfter,
    batter,
    batterStays,
    fielders: [],
    fielderMoves: [],
    throws: [],
    ballArrival: 1,
  };
}

function flightSeconds(hitType: string | null): number {
  if (hitType === 'fly_ball') return 2.05;
  if (hitType === 'pop_up') return 2;
  if (hitType === 'line_drive') return 1.4;
  if (hitType === 'grounder') return 1.3;
  return 1.4;
}

/** Plays where the batter is retired on a ground ball and runs toward first. */
const BATTER_GROUNDS_OUT = new Set([
  'ground_out', 'bunt_out', 'sacrifice_bunt', 'fielders_choice', 'double_play', 'triple_play',
]);

function diffRunners(
  before: Bases,
  after: Bases,
  scored: number[],
  batterId: number | null,
  names: Map<number, string>,
  halfEnded: boolean,
  eventType: string,
  batterBats?: string | null,
): RunnerCue[] {
  const thrownOut = eventType === 'caught_stealing' || BATTER_GROUNDS_OUT.has(eventType);
  const cues: RunnerCue[] = [];
  const seen = new Set<number>();
  for (const bag of ['first', 'second', 'third'] as const) {
    const occupant = before[bag];
    if (!occupant) continue;
    seen.add(occupant.id);
    const dest = bagOf(after, occupant.id);
    if (scored.includes(occupant.id)) {
      cues.push(moveCue(occupant, bag, 'home', 'score'));
      continue;
    }
    if (dest && dest !== bag) {
      cues.push(moveCue(occupant, bag, dest, 'run'));
      continue;
    }
    if (!dest && thrownOut) {
      cues.push(outCue(occupant, bag));
      continue;
    }
    if (!dest || halfEnded) {
      cues.push(stillCue(occupant, bag, 'fade'));
    }
  }
  if (batterId != null && !seen.has(batterId)) {
    const dest = bagOf(after, batterId);
    const occupant = { id: batterId, name: names.get(batterId) || nameOf(null) || 'Batter' };
    if (scored.includes(batterId)) cues.push(moveCue(occupant, 'home', 'home', 'score', batterBats));
    else if (dest) cues.push(moveCue(occupant, 'home', dest, 'run', batterBats));
    else if (BATTER_GROUNDS_OUT.has(eventType)) cues.push(outCue(occupant, 'home', batterBats));
  }
  for (const bag of ['first', 'second', 'third'] as const) {
    const occupant = after[bag];
    if (!occupant || seen.has(occupant.id) || occupant.id === batterId) continue;
    if (cues.some((cue) => cue.id === occupant.id)) continue;
    cues.push(stillCue(occupant, bag, 'place'));
  }
  return cues;
}

function moveCue(
  occupant: Occupant,
  from: Stand,
  to: Stand,
  action: 'run' | 'score',
  batterBats?: string | null,
): RunnerCue {
  const routed = routePoints(from, to, action === 'score', batterBats);
  return {
    id: occupant.id,
    name: occupant.name,
    action,
    points: routed.points,
    steps: routed.steps,
    seconds: runnerDuration(action, routed.steps),
  };
}

function nextStand(from: Stand): Stand {
  if (from === 'home') return 'first';
  if (from === 'first') return 'second';
  if (from === 'second') return 'third';
  return 'home';
}

/** A runner who is retired on the bases. The path stops short of the bag they were taking. */
function outCue(occupant: Occupant, from: Stand, batterBats?: string | null): RunnerCue {
  const goal = nextStand(from);
  const start = from === 'home' ? batterBoxPoint(batterBats) : FIELD_LANDMARKS[from];
  const bag = goal === 'home' ? FIELD_LANDMARKS.home : FIELD_LANDMARKS[goal];
  const stop = {
    x: start.x + (bag.x - start.x) * 0.8,
    y: start.y + (bag.y - start.y) * 0.8,
  };
  return {
    id: occupant.id,
    name: occupant.name,
    action: 'out',
    points: resample([start, stop]),
    steps: 1,
    seconds: runnerDuration('out', 1),
    goal,
  };
}

function stillCue(occupant: Occupant, bag: Bag, action: 'fade' | 'place'): RunnerCue {
  const spot = FIELD_LANDMARKS[bag];
  const point = fieldToWorld(spot.x, spot.y, 0);
  return { id: occupant.id, name: occupant.name, action, points: [point], steps: 1, seconds: runnerDuration(action, 1) };
}

function routePoints(
  from: Stand,
  to: Stand,
  score: boolean,
  batterBats?: string | null,
): { points: WorldPoint[]; steps: number } {
  let keys: Stand[];
  if (score && from === 'home') {
    keys = ['home', 'first', 'second', 'third', 'home'];
  } else if (score) {
    const order: Bag[] = ['first', 'second', 'third'];
    const start = Math.max(0, order.indexOf(from as Bag));
    keys = [...order.slice(start), 'home'];
  } else {
    const order: Stand[] = ['home', 'first', 'second', 'third'];
    const a = order.indexOf(from);
    const b = order.indexOf(to);
    keys = a <= b ? order.slice(a, b + 1) : [from, to];
  }
  const stops = keys.map((key, index) => {
    // The last step of a score is the plate itself. The opening step from
    // home is the batter's box, on the side that matches the batting hand.
    if (score && index === keys.length - 1) return HOME_PLATE;
    if (key === 'home') return batterBoxPoint(batterBats);
    return FIELD_LANDMARKS[key];
  });
  return { points: resample(stops), steps: Math.max(1, keys.length - 1) };
}

/** World position of a base bag. The same field point the bag mesh uses. */
export function standingPoint(base: Bag): WorldPoint {
  const spot = FIELD_LANDMARKS[base];
  return fieldToWorld(spot.x, spot.y, 0);
}

function resample(stops: { x: number; y: number }[]): WorldPoint[] {
  if (stops.length === 0) return [];
  const dense: { x: number; y: number }[] = [];
  for (let index = 0; index < stops.length - 1; index++) {
    const a = stops[index]!;
    const b = stops[index + 1]!;
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(2, Math.round(dist / 4));
    for (let step = 0; step < steps; step++) {
      const t = step / steps;
      dense.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  dense.push(stops[stops.length - 1]!);
  return dense.map((point) => fieldToWorld(point.x, point.y, 0));
}

function bagOf(bases: Bases, id: number): Bag | null {
  if (bases.first?.id === id) return 'first';
  if (bases.second?.id === id) return 'second';
  if (bases.third?.id === id) return 'third';
  return null;
}

function snapshotBases(event: ReplaySource, names: Map<number, string>): Bases {
  return {
    first: occupant(event.runnerFirstId, names),
    second: occupant(event.runnerSecondId, names),
    third: occupant(event.runnerThirdId, names),
  };
}

function basesFromIds(
  bases: { first: number | null; second: number | null; third: number | null },
  names: Map<number, string>,
): Bases {
  return {
    first: occupant(bases.first, names),
    second: occupant(bases.second, names),
    third: occupant(bases.third, names),
  };
}

function occupant(id: number | null | undefined, names: Map<number, string>): Occupant | null {
  if (id == null) return null;
  return { id, name: names.get(id) || 'Runner' };
}

function rememberNames(event: ReplaySource, names: Map<number, string>) {
  remember(names, event.batterId, event.batterName);
  remember(names, event.runnerFirstId, event.runnerFirstName);
  remember(names, event.runnerSecondId, event.runnerSecondName);
  remember(names, event.runnerThirdId, event.runnerThirdName);
  const scored = event.runnersScored ?? [];
  const scoredNames = event.runnersScoredNames ?? [];
  for (let i = 0; i < scored.length; i++) remember(names, scored[i], scoredNames[i]);
  if (event.eventType !== 'substitution' || !event.eventDetail) return;
  try {
    const detail = JSON.parse(event.eventDetail) as { inPlayerId?: number; inName?: string; outPlayerId?: number; outName?: string };
    remember(names, detail.inPlayerId, detail.inName);
    remember(names, detail.outPlayerId, detail.outName);
  } catch {
    // A substitution with a bad payload still keeps the runners already on base.
  }
}

function remember(names: Map<number, string>, id: number | null | undefined, name: string | null | undefined) {
  if (id == null || !name?.trim()) return;
  names.set(id, name.trim());
}

function nameOf(name: string | null | undefined): string {
  return name?.trim() || '';
}

function finite(value: number | string | null | undefined): number | null {
  if (value == null || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function isAutomaticOut(detail: string | null): boolean {
  return (detail || '').toLowerCase() === 'automatic_out_empty_slot';
}

export function pitchCaption(detail: string | null | undefined): string {
  const value = (detail || '').toLowerCase();
  if (value === 'ball') return 'Ball';
  if (value === 'foul') return 'Foul';
  if (value === 'called_strike') return 'Called strike';
  if (value === 'swinging_strike') return 'Swinging strike';
  if (value === 'strike') return 'Strike';
  if (value === 'in_play') return 'In play';
  if (!value) return 'Pitch';
  return value.replace(/_/g, ' ');
}

function normalizeHalf(half: string): 'top' | 'bot' {
  const value = half.trim().toLowerCase();
  return value === 'bot' || value === 'bottom' ? 'bot' : 'top';
}

function toPlayInput(event: ReplaySource): PlayInput {
  return {
    eventType: event.eventType,
    batterName: event.batterName,
    pitcherName: event.pitcherName ?? null,
    fieldingSequence: event.fieldingSequence,
    rbi: event.rbi ?? 0,
    runsScored: event.runsScored ?? 0,
    outsRecorded: event.outsRecorded ?? 0,
    runnersScoredNames: event.runnersScoredNames ?? [],
    runnerFirstName: event.runnerFirstName ?? null,
    runnerSecondName: event.runnerSecondName ?? null,
    runnerThirdName: event.runnerThirdName ?? null,
    runnerFirstId: event.runnerFirstId,
    runnerSecondId: event.runnerSecondId,
    runnerThirdId: event.runnerThirdId,
    eventDetail: event.eventDetail,
    balls: event.balls,
    strikes: event.strikes,
    half: normalizeHalf(event.half),
  };
}

function asEngineEvent(event: ReplaySource): GameEvent {
  return {
    id: event.id,
    gameId: 0,
    eventNumber: event.eventNumber,
    inning: event.inning,
    half: normalizeHalf(event.half),
    batterId: event.batterId,
    pitcherId: null,
    eventType: event.eventType as GameEvent['eventType'],
    eventDetail: event.eventDetail,
    rbi: event.rbi ?? 0,
    runsScored: event.runsScored ?? 0,
    outsRecorded: event.outsRecorded ?? 0,
    errorsOnPlay: 0,
    balls: event.balls ?? 0,
    strikes: event.strikes ?? 0,
    runnerFirstId: event.runnerFirstId,
    runnerSecondId: event.runnerSecondId,
    runnerThirdId: event.runnerThirdId,
    runnersScored: event.runnersScored ?? [],
    isDeleted: false,
    createdAt: '',
    createdBy: null,
  };
}

export function samplePath(points: WorldPoint[], t: number): WorldPoint {
  if (points.length === 0) return { x: 0, y: 0, z: 0 };
  if (points.length === 1 || t <= 0) return points[0]!;
  if (t >= 1) return points[points.length - 1]!;
  const scaled = t * (points.length - 1);
  const index = Math.min(points.length - 2, Math.floor(scaled));
  const span = scaled - index;
  const a = points[index]!;
  const b = points[index + 1]!;
  return {
    x: a.x + (b.x - a.x) * span,
    y: a.y + (b.y - a.y) * span,
    z: a.z + (b.z - a.z) * span,
  };
}

export function ordinalInning(inning: number): string {
  if (inning % 100 >= 11 && inning % 100 <= 13) return `${inning}th`;
  const suffix = inning % 10 === 1 ? 'st' : inning % 10 === 2 ? 'nd' : inning % 10 === 3 ? 'rd' : 'th';
  return `${inning}${suffix}`;
}

export function halfLabel(half: string, inning: number): string {
  return `${half === 'bot' ? 'Bottom' : 'Top'} ${ordinalInning(inning)}`;
}
