export interface SprayChartHit {
  hitLocationX: number;
  hitLocationY: number;
  hitType: string | null;
  hitHardness: string | null;
  eventType: string;
  isOut: boolean;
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

/** Peak height of a trajectory, used to keep fly / line / ground visually distinct. */
export function maxLift(trajectory: BallTrajectory): number {
  let max = 0;
  for (let i = 0; i < trajectory.air.length; i++) {
    max = Math.max(max, trajectory.ground[i].y - trajectory.air[i].y);
  }
  return max;
}
