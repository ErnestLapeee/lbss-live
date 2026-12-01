import { fill } from '@/lib/i18n/format';
import { messages } from '@/lib/i18n/messages';

export interface SprayChartHit {
  hitLocationX: number;
  hitLocationY: number;
  hitType: string | null;
  hitHardness: string | null;
  eventType: string;
  isOut: boolean;
  gameId?: number | null;
  awayTeam?: string | null;
  homeTeam?: string | null;
  playedOn?: string | null;
  inning?: number | null;
  half?: string | null;
  balls?: number | null;
  strikes?: number | null;
  pitcherName?: string | null;
}

/** Same field drawing as the flat chart, with a slight vertical tilt and room for arcs. */
export const SPRAY_VIEW = {
  width: 300,
  /** Visible slice starts below the empty sky and ends just under home plate. */
  originY: 42,
  height: 176,
  scaleY: 0.9,
  offsetY: 36,
} as const;

/** Paths start just in front of the plate so a full chart does not paint it out. */
const HOME = { x: 150, y: 183 };
const SAMPLES = 36;
const MIN_SCREEN_Y = 6;

const HIT_EVENTS = new Set([
  'single', 'bunt_single', 'double', 'ground_rule_double',
  'triple', 'home_run', 'inside_park_hr',
]);

const ERROR_EVENTS = new Set(['error', 'sac_bunt_error', 'sac_fly_error']);

export type SprayResult = 'hit' | 'out' | 'error';
export type TrajectoryKind = 'fly' | 'pop' | 'line' | 'ground' | 'none';
export type MarkerShape = 'circle' | 'square' | 'diamond';

export interface SprayPoint {
  x: number;
  y: number;
}

export interface BallTrajectory {
  kind: Exclude<TrajectoryKind, 'none'>;
  /** Path through the air (or along the ground, for a ground ball). */
  air: SprayPoint[];
  /** Straight track on the field, from home plate to the recorded spot. */
  ground: SprayPoint[];
}

export function sprayResult(eventType: string): SprayResult {
  if (HIT_EVENTS.has(eventType)) return 'hit';
  if (ERROR_EVENTS.has(eventType)) return 'error';
  return 'out';
}

export function resultColor(result: SprayResult): string {
  if (result === 'hit') return '#22c55e';
  if (result === 'error') return '#3b82f6';
  return '#ef4444';
}

/** Circle is the historical marker for flies, pop-ups, and balls with no type. */
export function markerShape(hitType: string | null | undefined): MarkerShape {
  if (hitType === 'grounder') return 'square';
  if (hitType === 'line_drive') return 'diamond';
  return 'circle';
}

export function markerSize(hitHardness: string | null | undefined, compact: boolean): number {
  const base = compact ? 1.55 : 2.35;
  if (hitHardness === 'hard') return base + (compact ? 0.45 : 0.5);
  if (hitHardness === 'soft') return Math.max(compact ? 1.1 : 1.2, base - (compact ? 0.45 : 0.45));
  return base;
}

export function trajectoryKind(hitType: string | null | undefined): TrajectoryKind {
  if (hitType === 'fly_ball') return 'fly';
  if (hitType === 'pop_up') return 'pop';
  if (hitType === 'line_drive') return 'line';
  if (hitType === 'grounder') return 'ground';
  return 'none';
}

export function fieldToScreen(x: number, y: number, lift = 0): SprayPoint {
  return {
    x,
    y: y * SPRAY_VIEW.scaleY + SPRAY_VIEW.offsetY - lift,
  };
}

export function isPlottable(hit: Pick<SprayChartHit, 'hitLocationX' | 'hitLocationY'>): boolean {
  return Number.isFinite(hit.hitLocationX) && Number.isFinite(hit.hitLocationY);
}

/** Screen-space height above the ground track. Ends at 0 so the path meets the marker. */
function heightAt(kind: Exclude<TrajectoryKind, 'none'>, t: number, depth: number, compact: boolean): number {
  const scale = compact ? 0.62 : 1;
  if (kind === 'ground') {
    const hop = Math.sin(t * Math.PI * 2);
    return Math.max(0, hop) * 1.8 * (1 - t * 0.35) * scale;
  }
  if (kind === 'line') {
    return (8 + depth * 0.11) * Math.sin(Math.PI * t) * scale;
  }
  if (kind === 'pop') {
    return (42 + depth * 0.32) * Math.sin(Math.PI * Math.min(1, t ** 0.75)) * scale;
  }
  return (16 + depth * 0.4) * Math.sin(Math.PI * t) * scale;
}

/**
 * Trajectory from home plate to the recorded landing spot.
 * Balls with no batted-ball type return null — callers keep the plain marker.
 * The landing coordinate is never moved; only the path between plate and spot is drawn.
 */
export function buildTrajectory(
  hit: Pick<SprayChartHit, 'hitLocationX' | 'hitLocationY' | 'hitType'>,
  compact = false,
): BallTrajectory | null {
  const kind = trajectoryKind(hit.hitType);
  if (kind === 'none' || !isPlottable(hit)) return null;

  const x1 = hit.hitLocationX;
  const y1 = hit.hitLocationY;
  const distance = Math.hypot(x1 - HOME.x, y1 - HOME.y);
  if (distance < 8) return null;

  const start = fieldToScreen(HOME.x, HOME.y);
  const end = fieldToScreen(x1, y1);
  const depth = Math.max(12, start.y - end.y);
  let side = x1 >= HOME.x ? 1 : -1;
  if (Math.abs(x1 - HOME.x) < 12) side = 1;

  const ground: SprayPoint[] = [];
  const air: SprayPoint[] = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const t = i / SAMPLES;
    const along = 0.025 + 0.975 * t;
    const gx = HOME.x + (x1 - HOME.x) * along;
    const gy = HOME.y + (y1 - HOME.y) * along;
    const onField = fieldToScreen(gx, gy);
    const height = heightAt(kind, along, depth, compact);
    const bow = height * (kind === 'ground' ? 0.05 : 0.22) * side;
    ground.push(onField);
    air.push({ x: onField.x + bow, y: onField.y - height });
  }

  let crest = 0;
  for (let i = 1; i < air.length; i++) {
    if (air[i].y < air[crest].y) crest = i;
  }
  if (air[crest].y < MIN_SCREEN_Y) {
    const have = ground[crest].y - air[crest].y;
    const need = ground[crest].y - MIN_SCREEN_Y;
    if (have > 0.01) {
      const fit = Math.max(0, need) / have;
      for (let i = 0; i < air.length; i++) {
        air[i] = {
          x: ground[i].x + (air[i].x - ground[i].x) * fit,
          y: ground[i].y - (ground[i].y - air[i].y) * fit,
        };
      }
    }
  }

  return { kind, air, ground };
}

export function pointsToPath(points: SprayPoint[]): string {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
    .join(' ');
}

const EVENT_TITLE: Record<string, string> = {
  single: 'Single',
  bunt_single: 'Bunt single',
  double: 'Double',
  ground_rule_double: 'Ground-rule double',
  triple: 'Triple',
  home_run: 'Home run',
  inside_park_hr: 'Inside-the-park home run',
  ground_out: 'Ground out',
  fly_out: 'Fly out',
  line_out: 'Line out',
  pop_out: 'Pop out',
  bunt_out: 'Bunt out',
  foul_out: 'Foul out',
  sacrifice_fly: 'Sacrifice fly',
  sacrifice_bunt: 'Sacrifice bunt',
  infield_fly: 'Infield fly',
  fielders_choice: "Fielder's choice",
  error: 'Error',
  sac_bunt_error: 'Sacrifice bunt, error',
  sac_fly_error: 'Sacrifice fly, error',
};

function textOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function numberOf(value: unknown): number | null {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** One chart ball from either the player query (snake_case) or the team query (camelCase). */
export function sprayHitFromRecord(row: Record<string, unknown>): SprayChartHit {
  const pitcherFirst = textOf(row.pitcherFirst ?? row.pitcher_first);
  const pitcherLast = textOf(row.pitcherLast ?? row.pitcher_last);
  const pitcherName = textOf(row.pitcherName ?? row.pitcher_name)
    ?? ([pitcherFirst, pitcherLast].filter(Boolean).join(' ') || null);
  const played = row.playedOn ?? row.played_on ?? row.scheduledAt ?? row.scheduled_at;
  return {
    hitLocationX: Number(row.hitLocationX ?? row.hit_location_x ?? 0),
    hitLocationY: Number(row.hitLocationY ?? row.hit_location_y ?? 0),
    hitType: textOf(row.hitType ?? row.hit_type),
    hitHardness: textOf(row.hitHardness ?? row.hit_hardness),
    eventType: String(row.eventType ?? row.event_type ?? ''),
    isOut: row.isOut === true || Number(row.outsRecorded ?? row.outs_recorded ?? 0) > 0,
    gameId: numberOf(row.gameId ?? row.game_id),
    awayTeam: textOf(row.awayTeam ?? row.away_team),
    homeTeam: textOf(row.homeTeam ?? row.home_team),
    playedOn: played == null ? null : String(played),
    inning: numberOf(row.inning),
    half: textOf(row.half),
    balls: numberOf(row.balls),
    strikes: numberOf(row.strikes),
    pitcherName,
  };
}

export function sprayHitDetail(hit: SprayChartHit, locale: 'en' | 'lv' = 'en'): { title: string; lines: string[] } {
  if (locale === 'lv') return sprayHitDetailLv(hit);
  const namedPlay = EVENT_TITLE[hit.eventType];
  const typeWord = hit.hitType === 'fly_ball'
    ? 'fly ball'
    : hit.hitType === 'pop_up'
      ? 'pop-up'
      : hit.hitType === 'line_drive'
        ? 'line drive'
        : hit.hitType === 'grounder'
          ? 'ground ball'
          : null;
  const hardness = hit.hitHardness === 'hard' || hit.hitHardness === 'soft' || hit.hitHardness === 'medium'
    ? hit.hitHardness
    : null;
  const title = namedPlay
    ? [namedPlay, typeWord, hardness].filter(Boolean).join(', ')
    : [ballLabel(hit), hardness].filter(Boolean).join(', ');
  const lines: string[] = [];
  if (hit.awayTeam && hit.homeTeam) lines.push(`${hit.awayTeam} at ${hit.homeTeam}`);
  if (hit.playedOn) {
    const date = new Date(hit.playedOn);
    if (!Number.isNaN(date.getTime())) {
      lines.push(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Riga',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(date));
    }
  }
  if (hit.inning != null) {
    const half = hit.half === 'bot' || hit.half === 'bottom' ? 'Bottom' : 'Top';
    lines.push(`${half} ${hit.inning}`);
  }
  if (hit.balls != null && hit.strikes != null) lines.push(`Count ${hit.balls}–${hit.strikes}`);
  if (hit.pitcherName) lines.push(`Pitcher ${hit.pitcherName}`);
  return { title, lines };
}

export function ballLabel(hit: Pick<SprayChartHit, 'eventType' | 'hitType'>): string {
  const resultWord = sprayResult(hit.eventType) === 'hit'
    ? 'Hit'
    : sprayResult(hit.eventType) === 'error'
      ? 'Error'
      : 'Out';
  const typeWord = hit.hitType === 'fly_ball'
    ? 'fly ball'
    : hit.hitType === 'pop_up'
      ? 'pop-up'
      : hit.hitType === 'line_drive'
        ? 'line drive'
        : hit.hitType === 'grounder'
          ? 'ground ball'
          : 'no batted-ball type';
  return `${resultWord}, ${typeWord}`;
}

const SPRAY_EVENT_KEYS = {
  single: 'single',
  bunt_single: 'buntSingle',
  double: 'double',
  ground_rule_double: 'groundRuleDouble',
  triple: 'triple',
  home_run: 'homeRun',
  inside_park_hr: 'insidePark',
  ground_out: 'groundOut',
  fly_out: 'flyOut',
  line_out: 'lineOut',
  pop_out: 'popOut',
  bunt_out: 'buntOut',
  foul_out: 'foulOut',
  sacrifice_fly: 'sacrificeFly',
  sacrifice_bunt: 'sacrificeBunt',
  infield_fly: 'infieldFly',
  fielders_choice: 'fieldersChoice',
  error: 'error',
  sac_bunt_error: 'sacBuntError',
  sac_fly_error: 'sacFlyError',
} as const;

function sprayHitDetailLv(hit: SprayChartHit): { title: string; lines: string[] } {
  const copy = messages.lv.spray;
  const eventKey = SPRAY_EVENT_KEYS[hit.eventType as keyof typeof SPRAY_EVENT_KEYS];
  const namedPlay = eventKey ? copy[eventKey] : null;
  const typeWord = hit.hitType === 'fly_ball'
    ? copy.flyBall
    : hit.hitType === 'pop_up'
      ? copy.popUp
      : hit.hitType === 'line_drive'
        ? copy.lineDrive
        : hit.hitType === 'grounder'
          ? copy.groundBall
          : null;
  const hardness = hit.hitHardness === 'hard'
    ? copy.hard
    : hit.hitHardness === 'soft'
      ? copy.soft
      : hit.hitHardness === 'medium'
        ? copy.medium
        : null;
  const fallback = [
    sprayResult(hit.eventType) === 'hit' ? copy.hit : sprayResult(hit.eventType) === 'error' ? copy.error : copy.out,
    typeWord ?? copy.noType,
  ].join(', ');
  const title = namedPlay
    ? [namedPlay, typeWord, hardness].filter(Boolean).join(', ')
    : [fallback, hardness].filter(Boolean).join(', ');
  const lines: string[] = [];
  if (hit.awayTeam && hit.homeTeam) lines.push(fill(copy.at, { away: hit.awayTeam, home: hit.homeTeam }));
  if (hit.playedOn) {
    const date = new Date(hit.playedOn);
    if (!Number.isNaN(date.getTime())) {
      lines.push(new Intl.DateTimeFormat('lv-LV', {
        timeZone: 'Europe/Riga',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(date));
    }
  }
  if (hit.inning != null) {
    lines.push(hit.half === 'bot' || hit.half === 'bottom'
      ? `${hit.inning}. ininga apakša`
      : `${hit.inning}. ininga augša`);
  }
  if (hit.balls != null && hit.strikes != null) lines.push(fill(copy.count, { balls: hit.balls, strikes: hit.strikes }));
  if (hit.pitcherName) lines.push(fill(copy.pitcher, { name: hit.pitcherName }));
  return { title, lines };
}

/** Peak height of a trajectory, used to keep fly / line / ground visually distinct. */
export function maxLift(trajectory: BallTrajectory): number {
  let max = 0;
  for (let i = 0; i < trajectory.air.length; i++) {
    max = Math.max(max, trajectory.ground[i].y - trajectory.air[i].y);
  }
  return max;
}

/**
 * World units per spray-chart field pixel.
 * Home plate is the origin, up is +Y, and center field is +Z.
 * First base is -X. A camera looking out from home toward center field (+Z)
 * then has first base on the batter's right, and the bases run
 * home → first → second → third counterclockwise from above.
 */
export const FIELD_SCALE = 0.09;

const SAMPLES_3D = 48;

export interface WorldPoint {
  x: number;
  y: number;
  z: number;
}

export interface Trajectory3D {
  kind: Exclude<TrajectoryKind, 'none'>;
  /** Path through the air. The last point is the recorded landing spot, on the ground. */
  points: WorldPoint[];
  /** Straight track on the field from home plate to that same landing spot. */
  ground: WorldPoint[];
}

export function fieldToWorld(x: number, y: number, height = 0): WorldPoint {
  return {
    // Field x grows toward first base on the chart. Negate it: looking toward
    // +Z, world +X is on the left, and first base has to be on the right.
    x: (HOME.x - x) * FIELD_SCALE,
    y: height,
    z: (HOME.y - y) * FIELD_SCALE,
  };
}

export function markerWorldRadius(hitHardness: string | null | undefined): number {
  const base = 0.2;
  if (hitHardness === 'hard') return base + 0.055;
  if (hitHardness === 'soft') return Math.max(0.12, base - 0.05);
  return base;
}

/** Height above the field along a path. t is 0 at home plate and 1 at the landing spot. */
function worldArcHeight(kind: Exclude<TrajectoryKind, 'none'>, t: number, distance: number): number {
  if (kind === 'ground') {
    const hop = Math.max(0, Math.sin(t * Math.PI * 4));
    return hop * 0.07 * (1 - t * 0.2);
  }
  const peak = kind === 'fly'
    ? Math.max(1.45, distance * 0.42)
    : kind === 'pop'
      ? Math.max(3.4, distance * 1.35)
      : Math.max(0.2, distance * 0.048);
  if (kind === 'pop') return peak * Math.sin(Math.PI * Math.min(1, t ** 0.5));
  if (kind === 'line') return peak * Math.sin(Math.PI * t);
  return peak * Math.sin(Math.PI * Math.min(1, t ** 0.9));
}

/**
 * 3D path from home plate to the recorded landing spot.
 * Height is only a reading of the batted-ball type: flies arc high, pop-ups higher
 * over their (usually shorter) carry, line drives stay low, ground balls hug the field.
 * A ball with no type returns null so the caller can leave a marker on the ground.
 * The landing coordinate is never moved.
 */
export function buildTrajectory3D(
  hit: Pick<SprayChartHit, 'hitLocationX' | 'hitLocationY' | 'hitType'>,
): Trajectory3D | null {
  const kind = trajectoryKind(hit.hitType);
  if (kind === 'none' || !isPlottable(hit)) return null;

  const x1 = Number(hit.hitLocationX);
  const y1 = Number(hit.hitLocationY);
  const distancePx = Math.hypot(x1 - HOME.x, y1 - HOME.y);
  if (distancePx < 8) return null;
  const distance = distancePx * FIELD_SCALE;

  const points: WorldPoint[] = [];
  const ground: WorldPoint[] = [];
  for (let i = 0; i <= SAMPLES_3D; i++) {
    const t = i / SAMPLES_3D;
    const fx = HOME.x + (x1 - HOME.x) * t;
    const fy = HOME.y + (y1 - HOME.y) * t;
    const height = i === 0 || i === SAMPLES_3D ? 0 : worldArcHeight(kind, t, distance);
    points.push(fieldToWorld(fx, fy, height));
    ground.push(fieldToWorld(fx, fy, 0));
  }

  const landing = fieldToWorld(x1, y1, 0);
  points[points.length - 1] = landing;
  ground[ground.length - 1] = landing;
  return { kind, points, ground };
}

export function maxWorldHeight(trajectory: Trajectory3D): number {
  let max = 0;
  for (const point of trajectory.points) max = Math.max(max, point.y);
  return max;
}
