import { isNumberedFielder } from '@lbss/shared';
import { FIELD_LANDMARKS, FIELDER_SPOTS } from '@/components/stats/ballpark-3d';
import { fieldToWorld, type WorldPoint } from '@/components/stats/spray-chart-geometry';
import { buildPositionMapsByEvent } from '@/lib/position-maps-by-event';

/** Spoken order used by the fielding animation. Matches the scorebook positions. */
export const FIELDING_ORDER_NAME: Record<number, string> = {
  1: 'pitcher',
  2: 'catcher',
  3: 'first base',
  4: 'second',
  5: 'third base',
  6: 'shortstop',
  7: 'left field',
  8: 'center field',
  9: 'right field',
  11: 'EF',
  12: 'EF2',
  13: 'EF3',
  14: 'EF4',
  15: 'EF5',
  16: 'EF6',
};

export type FieldingRole = 'assist' | 'putout' | 'error';

export interface FieldingStep {
  position: number;
  role: FieldingRole;
}

const ERROR_EVENT_TYPES = new Set(['error', 'sac_bunt_error', 'sac_fly_error', 'advance_on_error']);

/**
 * Positions charged with an error in one scorebook segment ("E6", "E11", "E56").
 * Same reading as finalize-game: E11–E16 are one extra fielder, not two digits.
 */
function errorPositionsFromSegment(segment: string): number[] {
  const text = segment.trim();
  if (!/^e/i.test(text)) return [];
  const tail = text.slice(1).replace(/\D/g, '');
  const combined = Number(tail);
  if (combined >= 11 && isNumberedFielder(combined)) return [combined];
  const positions: number[] = [];
  for (const ch of tail) {
    const position = Number(ch);
    if (position >= 1 && position <= 9) positions.push(position);
  }
  return positions;
}

/**
 * Scorebook sequence in the order the ball visits the fielders.
 * "6-3" is an assist then a putout. "6-4-3" keeps every fielder.
 * An error stops the chain at that fielder: nothing after them is a putout.
 * A play whose event is an error, with no E prefix, still ends on the error.
 */
export function parseFieldingSequence(sequence: string | null | undefined, eventType?: string | null): FieldingStep[] {
  if (!sequence?.trim()) return [];
  const segments = sequence.trim().split('-').map((segment) => segment.trim()).filter(Boolean);
  const steps: FieldingStep[] = [];
  for (const segment of segments) {
    if (/^e/i.test(segment)) {
      const position = errorPositionsFromSegment(segment)[0];
      if (position != null) steps.push({ position, role: 'error' });
      break;
    }
    if (!/^\d+$/.test(segment)) continue;
    const position = Number(segment);
    if (!isNumberedFielder(position)) continue;
    steps.push({ position, role: 'assist' });
  }
  if (steps.length === 0) return [];
  if (steps.some((step) => step.role === 'error')) return steps;
  if (eventType && ERROR_EVENT_TYPES.has(eventType)) {
    return steps.map((step, index) => ({
      position: step.position,
      role: index === steps.length - 1 ? 'error' : 'assist',
    }));
  }
  return steps.map((step, index) => ({
    position: step.position,
    role: index === steps.length - 1 ? 'putout' : 'assist',
  }));
}

/** Position names in the order the defenders touch the ball. Stops at an error. */
export function fieldingAnimationOrder(sequence: string | null | undefined, eventType?: string | null): string[] {
  const order: string[] = [];
  for (const step of parseFieldingSequence(sequence, eventType)) {
    order.push(FIELDING_ORDER_NAME[step.position] ?? String(step.position));
    if (step.role === 'error') break;
  }
  return order;
}

export interface FielderCue {
  playerId: number;
  name: string;
  position: number;
  home: WorldPoint;
}

export interface FielderMove {
  playerId: number;
  name: string;
  position: number;
  action: 'move' | 'fade' | 'enter';
  points: WorldPoint[];
  /** Progress through the beat, 0–1. */
  start: number;
  end: number;
  result: 'out' | 'error' | null;
}

export interface ThrowCue {
  from: WorldPoint;
  to: WorldPoint;
  start: number;
  end: number;
}

interface PlannedMove {
  playerId: number;
  name: string;
  position: number;
  action: 'move' | 'fade' | 'enter';
  points: WorldPoint[];
  startSec: number;
  endSec: number;
  result: 'out' | 'error' | null;
}

interface PlannedThrow {
  from: WorldPoint;
  to: WorldPoint;
  startSec: number;
  endSec: number;
}

export interface FieldingPlan {
  moves: PlannedMove[];
  throws: PlannedThrow[];
  flightSec: number;
  endSec: number;
}

export interface ReplayLineupPlayer {
  playerId: number;
  teamId: number;
  position: number | null;
  isActive: boolean;
  firstName: string;
  lastName: string;
}

export interface ReplayDefenseContext {
  homeTeamId: number;
  awayTeamId: number;
  lineups: ReplayLineupPlayer[];
}

interface Person {
  firstName: string;
  lastName: string;
}

/** Last name when it is unique on the field. First name when two fielders share a last name. */
export function fielderLabels(players: Array<{ playerId: number; firstName: string; lastName: string }>): Map<number, string> {
  const lastCounts = new Map<string, number>();
  for (const player of players) {
    const last = player.lastName.trim();
    lastCounts.set(last, (lastCounts.get(last) ?? 0) + 1);
  }
  const firstCounts = new Map<string, number>();
  for (const player of players) {
    const last = player.lastName.trim();
    if ((lastCounts.get(last) ?? 0) < 2) continue;
    const token = (player.firstName.trim().split(/\s+/)[0] ?? '').toLowerCase();
    const key = `${last}|${token}`;
    firstCounts.set(key, (firstCounts.get(key) ?? 0) + 1);
  }
  const labels = new Map<number, string>();
  for (const player of players) {
    const last = player.lastName.trim();
    const token = player.firstName.trim().split(/\s+/)[0] ?? '';
    let label = last || token || 'Fielder';
    if ((lastCounts.get(last) ?? 0) > 1) {
      const key = `${last}|${token.toLowerCase()}`;
      label = token && (firstCounts.get(key) ?? 0) <= 1 ? token : `${token} ${last}`.trim();
    }
    labels.set(player.playerId, fitLabel(label));
  }
  return labels;
}

function fitLabel(name: string): string {
  const clean = name.trim();
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 13)}…`;
}

function splitName(full: string): Person {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { firstName: '', lastName: parts[0] ?? '' };
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1]! };
}

function fieldersFromMap(posMap: Map<number, number> | undefined, people: Map<number, Person>): FielderCue[] {
  if (!posMap) return [];
  const rows: Array<{ playerId: number; position: number; firstName: string; lastName: string }> = [];
  for (const [position, playerId] of posMap) {
    if (!isNumberedFielder(position) || !FIELDER_SPOTS[position]) continue;
    const person = people.get(playerId) ?? { firstName: '', lastName: '' };
    rows.push({ playerId, position, firstName: person.firstName, lastName: person.lastName });
  }
  const labels = fielderLabels(rows);
  return rows
    .sort((a, b) => a.position - b.position)
    .map((row) => {
      const spot = FIELDER_SPOTS[row.position]!;
      return {
        playerId: row.playerId,
        position: row.position,
        name: labels.get(row.playerId) || 'Fielder',
        home: fieldToWorld(spot.x, spot.y, 0),
      };
    });
}

function mapFromFielders(fielders: FielderCue[]): Map<number, number> {
  const map = new Map<number, number>();
  for (const fielder of fielders) map.set(fielder.position, fielder.playerId);
  return map;
}

interface DefenseEvent {
  id: number;
  eventNumber: number;
  eventType: string;
  eventDetail: string | null;
  half: string;
}

function harvestNames(events: DefenseEvent[], people: Map<number, Person>) {
  for (const event of events) {
    if (event.eventType !== 'substitution' || !event.eventDetail) continue;
    let detail: {
      inPlayerId?: number;
      outPlayerId?: number;
      inName?: string;
      outName?: string;
      changes?: Array<{ playerId?: number; firstName?: string; lastName?: string }>;
    } = {};
    try {
      detail = JSON.parse(event.eventDetail);
    } catch {
      continue;
    }
    for (const change of detail.changes ?? []) {
      const playerId = Number(change.playerId);
      if (!Number.isFinite(playerId) || people.has(playerId)) continue;
      people.set(playerId, { firstName: change.firstName ?? '', lastName: change.lastName ?? '' });
    }
    const takeFull = (id: number | undefined, full: string | undefined) => {
      const playerId = Number(id);
      if (!Number.isFinite(playerId) || people.has(playerId) || !full?.trim()) return;
      people.set(playerId, splitName(full));
    };
    takeFull(detail.inPlayerId, detail.inName);
    takeFull(detail.outPlayerId, detail.outName);
  }
}

function invertSubstitution(after: FielderCue[], event: DefenseEvent, people: Map<number, Person>): FielderCue[] {
  if (event.eventType !== 'substitution' || !event.eventDetail) return after;
  let detail: {
    kind?: string;
    position?: number;
    inPlayerId?: number;
    outPlayerId?: number;
    changes?: Array<{ playerId?: number; oldPosition?: number }>;
  } = {};
  try {
    detail = JSON.parse(event.eventDetail);
  } catch {
    return after;
  }
  const map = mapFromFielders(after);
  const clearPlayer = (playerId: number) => {
    for (const [position, id] of [...map]) {
      if (id === playerId) map.delete(position);
    }
  };
  if (detail.kind === 'position_swap' && Array.isArray(detail.changes)) {
    for (const change of detail.changes) {
      const playerId = Number(change.playerId);
      const oldPosition = Number(change.oldPosition);
      if (!Number.isFinite(playerId)) continue;
      clearPlayer(playerId);
      if (isNumberedFielder(oldPosition)) map.set(oldPosition, playerId);
    }
    return fieldersFromMap(map, people);
  }
  if (detail.kind === 'player_change') {
    const inPlayerId = Number(detail.inPlayerId);
    const outPlayerId = Number(detail.outPlayerId);
    const position = Number(detail.position);
    if (Number.isFinite(inPlayerId)) clearPlayer(inPlayerId);
    if (Number.isFinite(outPlayerId) && isNumberedFielder(position)) map.set(position, outPlayerId);
    return fieldersFromMap(map, people);
  }
  return after;
}

export interface DefenseBook {
  fieldersAt(eventId: number, half: string): FielderCue[];
  fieldersBefore(eventId: number, half: string): FielderCue[];
}

function normalizeHalf(half: string): 'top' | 'bot' {
  const value = half.trim().toLowerCase();
  return value === 'bot' || value === 'bottom' ? 'bot' : 'top';
}

export function buildDefenseBook(events: DefenseEvent[], context: ReplayDefenseContext | undefined): DefenseBook {
  const empty = [] as FielderCue[];
  if (!context) {
    return { fieldersAt: () => empty, fieldersBefore: () => empty };
  }
  const people = new Map<number, Person>();
  for (const row of context.lineups) {
    if (row.playerId == null) continue;
    people.set(row.playerId, { firstName: row.firstName ?? '', lastName: row.lastName ?? '' });
  }
  harvestNames(events, people);
  const maps = buildPositionMapsByEvent(
    events.map((event) => ({
      id: event.id,
      eventNumber: event.eventNumber,
      eventType: event.eventType,
      eventDetail: event.eventDetail,
    })),
    context.lineups
      .filter((row) => row.playerId != null)
      .map((row) => ({
        playerId: row.playerId,
        teamId: row.teamId,
        position: row.position,
        isActive: row.isActive,
      })),
  );
  const ordered = [...events].sort((a, b) => a.eventNumber - b.eventNumber || a.id - b.id);
  const indexById = new Map(ordered.map((event, index) => [event.id, index]));
  const teamForHalf = (half: string) => (normalizeHalf(half) === 'top' ? context.homeTeamId : context.awayTeamId);
  const at = (eventId: number, half: string) => fieldersFromMap(maps.get(eventId)?.get(teamForHalf(half)), people);
  return {
    fieldersAt: at,
    fieldersBefore(eventId, half) {
      const index = indexById.get(eventId) ?? -1;
      if (index > 0) {
        const previous = ordered[index - 1]!;
        return fieldersFromMap(maps.get(previous.id)?.get(teamForHalf(half)), people);
      }
      const event = ordered[index];
      if (event) return invertSubstitution(at(eventId, half), event, people);
      return at(eventId, half);
    },
  };
}

/** Where a throw is caught. Infielders who are not the first to touch a batted ball step to the bag. */
const RECEIVER_BAG: Record<number, { x: number; y: number }> = {
  2: FIELD_LANDMARKS.home,
  3: FIELD_LANDMARKS.first,
  4: FIELD_LANDMARKS.second,
  5: FIELD_LANDMARKS.third,
  6: FIELD_LANDMARKS.second,
};

const THROW_SEC = 0.9;
/** The ball reaches the clicked spot, then the fielder finishes running onto it. */
const FIELD_LAG = 0.45;

function approach(home: { x: number; y: number }, target: { x: number; y: number }, gap: number): { x: number; y: number } {
  const dx = target.x - home.x;
  const dy = target.y - home.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= gap + 0.5) return { x: home.x, y: home.y };
  const travel = dist - gap;
  return { x: home.x + (dx / dist) * travel, y: home.y + (dy / dist) * travel };
}

function fieldPath(from: { x: number; y: number }, to: { x: number; y: number }): WorldPoint[] | null {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  if (dist < 1.5) return null;
  const steps = Math.max(2, Math.round(dist / 4));
  const points: WorldPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    points.push(fieldToWorld(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, 0));
  }
  return points;
}

function resultOf(step: FieldingStep, index: number, eventType: string): 'out' | 'error' | null {
  if (step.role === 'error') return 'error';
  if (step.role === 'putout') return 'out';
  if ((eventType === 'double_play' || eventType === 'triple_play') && index > 0) return 'out';
  return null;
}

/**
 * Movement and throws for the fielders the sequence names.
 * A missing defender ends the chain. No throw is added past that gap.
 */
export function planFielding(input: {
  eventType: string;
  fieldingSequence: string | null;
  landing: { x: number; y: number } | null;
  batted: boolean;
  flightSec: number;
  fielders: FielderCue[];
}): FieldingPlan | null {
  const chain = parseFieldingSequence(input.fieldingSequence, input.eventType);
  if (chain.length === 0) return null;
  const byPosition = new Map(input.fielders.map((fielder) => [fielder.position, fielder]));
  const resolved: Array<{ step: FieldingStep; fielder: FielderCue }> = [];
  for (const step of chain) {
    const fielder = byPosition.get(step.position);
    if (!fielder) break;
    resolved.push({ step, fielder });
    if (step.role === 'error') break;
  }
  if (resolved.length === 0) return null;

  const homes = resolved.map((item) => FIELDER_SPOTS[item.step.position]!);
  const spots = resolved.map((item, index) => {
    const home = homes[index]!;
    if (index === 0 && input.batted && input.landing) return approach(home, input.landing, 0);
    if (index === 0) return home;
    const bag = RECEIVER_BAG[item.step.position];
    if (bag) return approach(home, bag, 0);
    return home;
  });

  const flightSec = input.batted ? input.flightSec : 0;
  const chase = input.batted ? FIELD_LAG : 0;
  const moves: PlannedMove[] = [];
  const first = resolved[0]!;
  const firstPath = fieldPath(homes[0]!, spots[0]!);
  const firstResult = resultOf(first.step, 0, input.eventType);
  if (firstPath || firstResult) {
    moves.push({
      playerId: first.fielder.playerId,
      name: first.fielder.name,
      position: first.step.position,
      action: 'move',
      points: firstPath ?? [fieldToWorld(homes[0]!.x, homes[0]!.y, 0)],
      startSec: 0,
      endSec: (input.batted ? Math.max(flightSec, 0.2) : 0.2) + chase,
      result: firstResult,
    });
  }

  const throws: PlannedThrow[] = [];
  let cursor = flightSec + chase;
  for (let index = 0; index < resolved.length - 1; index++) {
    const fromSpot = index === 0 && input.batted && input.landing ? input.landing : spots[index]!;
    const toSpot = spots[index + 1]!;
    const startSec = cursor;
    const endSec = cursor + THROW_SEC;
    cursor = endSec;
    throws.push({
      from: fieldToWorld(fromSpot.x, fromSpot.y, 0),
      to: fieldToWorld(toSpot.x, toSpot.y, 0),
      startSec,
      endSec,
    });
    const receiver = resolved[index + 1]!;
    const path = fieldPath(homes[index + 1]!, spots[index + 1]!) ?? [fieldToWorld(homes[index + 1]!.x, homes[index + 1]!.y, 0)];
    moves.push({
      playerId: receiver.fielder.playerId,
      name: receiver.fielder.name,
      position: receiver.step.position,
      action: 'move',
      points: path,
      startSec,
      endSec,
      result: resultOf(receiver.step, index + 1, input.eventType),
    });
  }

  return { moves, throws, flightSec, endSec: Math.max(cursor, flightSec, 0.45) };
}

/** A caught stealing has no scorebook chain. The catcher throws to the base the runner was taking. */
export function planCaughtStealing(
  goal: 'first' | 'second' | 'third' | 'home',
  fielders: FielderCue[],
): FieldingPlan | null {
  const catcherSpot = FIELDER_SPOTS[2];
  if (!catcherSpot) return null;
  const bag = goal === 'home' ? FIELD_LANDMARKS.home : FIELD_LANDMARKS[goal];
  const startSec = 0.45;
  const endSec = startSec + THROW_SEC;
  const moves: PlannedMove[] = [];
  const cover = coveringFielder(goal, fielders);
  if (cover && cover.position !== 2) {
    const home = FIELDER_SPOTS[cover.position];
    if (home) {
      moves.push({
        playerId: cover.playerId,
        name: cover.name,
        position: cover.position,
        action: 'move',
        points: fieldPath(home, bag) ?? [fieldToWorld(home.x, home.y, 0)],
        startSec,
        endSec: Math.max(startSec + 0.2, endSec - 0.08),
        result: 'out',
      });
    }
  }
  return {
    moves,
    throws: [{
      from: fieldToWorld(catcherSpot.x, catcherSpot.y, 0),
      to: fieldToWorld(bag.x, bag.y, 0),
      startSec,
      endSec,
    }],
    flightSec: startSec,
    endSec,
  };
}

function coveringFielder(
  goal: 'first' | 'second' | 'third' | 'home',
  fielders: FielderCue[],
): FielderCue | null {
  if (goal === 'second') {
    const bag = FIELD_LANDMARKS.second;
    const distance = (fielder: FielderCue) => {
      const spot = FIELDER_SPOTS[fielder.position];
      if (!spot) return Number.POSITIVE_INFINITY;
      return Math.hypot(spot.x - bag.x, spot.y - bag.y);
    };
    const second = fielders.find((fielder) => fielder.position === 4) ?? null;
    const short = fielders.find((fielder) => fielder.position === 6) ?? null;
    if (second && short) return distance(short) <= distance(second) + 2 ? short : second;
    return short ?? second;
  }
  const position = goal === 'third' ? 5 : goal === 'first' ? 3 : 1;
  return fielders.find((fielder) => fielder.position === position) ?? null;
}

export function diffDefense(before: FielderCue[], after: FielderCue[]): PlannedMove[] {
  const beforeById = new Map(before.map((fielder) => [fielder.playerId, fielder]));
  const afterById = new Map(after.map((fielder) => [fielder.playerId, fielder]));
  const moves: PlannedMove[] = [];
  for (const fielder of before) {
    const next = afterById.get(fielder.playerId);
    if (!next) {
      moves.push({
        playerId: fielder.playerId,
        name: fielder.name,
        position: fielder.position,
        action: 'fade',
        points: [fielder.home],
        startSec: 0,
        endSec: 0.9,
        result: null,
      });
      continue;
    }
    if (next.position !== fielder.position) {
      const from = FIELDER_SPOTS[fielder.position];
      const to = FIELDER_SPOTS[next.position];
      moves.push({
        playerId: fielder.playerId,
        name: next.name,
        position: next.position,
        action: 'move',
        points: from && to ? (fieldPath(from, to) ?? [next.home]) : [fielder.home, next.home],
        startSec: 0,
        endSec: 1.05,
        result: null,
      });
    }
  }
  for (const fielder of after) {
    if (beforeById.has(fielder.playerId)) continue;
    moves.push({
      playerId: fielder.playerId,
      name: fielder.name,
      position: fielder.position,
      action: 'enter',
      points: [fielder.home],
      startSec: 0,
      endSec: 0.9,
      result: null,
    });
  }
  return moves;
}

export function scalePlan(plan: FieldingPlan, motion: number): { moves: FielderMove[]; throws: ThrowCue[]; ballArrival: number } {
  const safe = motion > 0 ? motion : 1;
  const frac = (seconds: number) => Math.max(0, Math.min(1, seconds / safe));
  return {
    moves: plan.moves.map((move) => ({
      playerId: move.playerId,
      name: move.name,
      position: move.position,
      action: move.action,
      points: move.points,
      start: frac(move.startSec),
      end: frac(move.endSec),
      result: move.result,
    })),
    throws: plan.throws.map((throwCue) => ({
      from: throwCue.from,
      to: throwCue.to,
      start: frac(throwCue.startSec),
      end: frac(throwCue.endSec),
    })),
    ballArrival: plan.flightSec > 0 ? frac(plan.flightSec) : 1,
  };
}

export function sampleThrow(from: WorldPoint, to: WorldPoint, t: number): WorldPoint {
  const linear = Math.max(0, Math.min(1, t));
  const clamped = 1 - (1 - linear) ** 1.35;
  const distance = Math.hypot(to.x - from.x, to.z - from.z);
  const arc = Math.sin(Math.PI * clamped) * Math.min(1.25, 0.22 + distance * 0.42);
  return {
    x: from.x + (to.x - from.x) * clamped,
    y: from.y + (0.34 - from.y) * clamped + arc,
    z: from.z + (to.z - from.z) * clamped,
  };
}
