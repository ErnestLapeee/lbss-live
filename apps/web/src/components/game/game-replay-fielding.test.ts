import { describe, expect, it } from 'vitest';
import { FIELD_LANDMARKS, FIELDER_SPOTS } from '@/components/stats/ballpark-3d';
import { fieldToWorld } from '@/components/stats/spray-chart-geometry';
import {
  buildDefenseBook,
  fieldingAnimationOrder,
  fielderLabels,
  parseFieldingSequence,
  planFielding,
  type FielderCue,
  type ReplayLineupPlayer,
} from './game-replay-fielding';

function player(position: number, playerId = position, lastName = `Pos${position}`): ReplayLineupPlayer {
  return {
    playerId,
    teamId: 1,
    position,
    isActive: true,
    firstName: 'Ada',
    lastName,
  };
}

function fielders(positions: number[]): FielderCue[] {
  return positions.map((position) => {
    const spot = FIELDER_SPOTS[position]!;
    return {
      playerId: position,
      position,
      name: `Pos${position}`,
      home: fieldToWorld(spot.x, spot.y, 0),
    };
  });
}

describe('fielding sequence', () => {
  it('reads 6-3 as shortstop then first base, and 6-4-3 as shortstop, second, first base', () => {
    expect(parseFieldingSequence('6-3')).toEqual([
      { position: 6, role: 'assist' },
      { position: 3, role: 'putout' },
    ]);
    expect(fieldingAnimationOrder('6-3')).toEqual(['shortstop', 'first base']);
    expect(parseFieldingSequence('6-4-3')).toEqual([
      { position: 6, role: 'assist' },
      { position: 4, role: 'assist' },
      { position: 3, role: 'putout' },
    ]);
    expect(fieldingAnimationOrder('6-4-3')).toEqual(['shortstop', 'second', 'first base']);
    expect(fieldingAnimationOrder('3')).toEqual(['first base']);
    expect(fieldingAnimationOrder('2-6')).toEqual(['catcher', 'shortstop']);
  });

  it('stops the chain at the error fielder and does not add a putout after it', () => {
    expect(parseFieldingSequence('E6')).toEqual([{ position: 6, role: 'error' }]);
    expect(fieldingAnimationOrder('E6')).toEqual(['shortstop']);
    expect(parseFieldingSequence('6-4-E3')).toEqual([
      { position: 6, role: 'assist' },
      { position: 4, role: 'assist' },
      { position: 3, role: 'error' },
    ]);
    expect(fieldingAnimationOrder('6-4-E3')).toEqual(['shortstop', 'second', 'first base']);
    expect(parseFieldingSequence('6-4-E3').some((step) => step.role === 'putout')).toBe(false);
    expect(fieldingAnimationOrder('5-E3-6')).toEqual(['third base', 'first base']);
    expect(parseFieldingSequence('7', 'error')).toEqual([{ position: 7, role: 'error' }]);
    expect(fieldingAnimationOrder('E11')).toEqual(['EF']);
    expect(parseFieldingSequence('')).toEqual([]);
    expect(fieldingAnimationOrder(null)).toEqual([]);
  });

  it('animates 6-3 as a throw from shortstop to first, and 6-4-3 as both throws', () => {
    const defense = fielders([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const ground = planFielding({
      eventType: 'ground_out',
      fieldingSequence: '6-3',
      landing: { x: 124, y: 101 },
      batted: true,
      flightSec: 0.95,
      fielders: defense,
    })!;
    expect(ground.moves.map((move) => move.position)).toEqual([6, 3]);
    expect(ground.throws).toHaveLength(1);
    expect(ground.moves.find((move) => move.position === 3)?.result).toBe('out');
    expect(ground.moves.find((move) => move.position === 6)?.result).toBeNull();

    const turn = planFielding({
      eventType: 'double_play',
      fieldingSequence: '6-4-3',
      landing: { x: 130, y: 100 },
      batted: true,
      flightSec: 0.95,
      fielders: defense,
    })!;
    expect(turn.moves.map((move) => move.position)).toEqual([6, 4, 3]);
    expect(turn.throws).toHaveLength(2);
    expect(turn.throws[0]!.startSec).toBeLessThan(turn.throws[1]!.startSec);
    expect(turn.moves.find((move) => move.position === 4)?.result).toBe('out');
    expect(turn.moves.find((move) => move.position === 3)?.result).toBe('out');

    const error = planFielding({
      eventType: 'ground_out',
      fieldingSequence: '6-4-E3',
      landing: { x: 130, y: 100 },
      batted: true,
      flightSec: 0.95,
      fielders: defense,
    })!;
    expect(error.moves.map((move) => move.position)).toEqual([6, 4, 3]);
    expect(error.throws).toHaveLength(2);
    expect(error.moves.find((move) => move.position === 3)?.result).toBe('error');
    expect(error.moves.some((move) => move.result === 'out')).toBe(false);
  });

  it('carries the fielder onto the ball and the base', () => {
    const landing = { x: 124, y: 101 };
    const plan = planFielding({
      eventType: 'ground_out',
      fieldingSequence: '6-3',
      landing,
      batted: true,
      flightSec: 0.95,
      fielders: fielders([3, 6]),
    })!;
    const end = (position: number) => {
      const move = plan.moves.find((item) => item.position === position)!;
      return move.points[move.points.length - 1]!;
    };
    const ball = fieldToWorld(landing.x, landing.y, 0);
    const bag = fieldToWorld(FIELD_LANDMARKS.first.x, FIELD_LANDMARKS.first.y, 0);
    expect(end(6).x).toBeCloseTo(ball.x, 4);
    expect(end(6).z).toBeCloseTo(ball.z, 4);
    expect(end(3).x).toBeCloseTo(bag.x, 4);
    expect(end(3).z).toBeCloseTo(bag.z, 4);
  });

  it('keeps the pitcher and corners in the diamond and the middle infield back', () => {
    const dirt = [
      { x: 150, y: 78 },
      { x: 202, y: 130 },
      { x: 150, y: 182 },
      { x: 98, y: 130 },
    ];
    const inside = (point: { x: number; y: number }) => {
      let contained = false;
      for (let i = 0, j = dirt.length - 1; i < dirt.length; j = i++) {
        const a = dirt[i]!;
        const b = dirt[j]!;
        const crosses = (a.y > point.y) !== (b.y > point.y)
          && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
        if (crosses) contained = !contained;
      }
      return contained;
    };
    expect(inside(FIELDER_SPOTS[1]!)).toBe(true);
    const mound = FIELDER_SPOTS[1]!;
    const plate = FIELD_LANDMARKS.home;
    const corners: Array<[number, { x: number; y: number }]> = [
      [3, FIELD_LANDMARKS.first],
      [5, FIELD_LANDMARKS.third],
    ];
    for (const [position, bag] of corners) {
      const spot = FIELDER_SPOTS[position]!;
      const toBag = Math.hypot(spot.x - bag.x, spot.y - bag.y);
      const toMound = Math.hypot(spot.x - mound.x, spot.y - mound.y);
      const fromHome = Math.hypot(spot.x - plate.x, spot.y - plate.y);
      const bagFromHome = Math.hypot(bag.x - plate.x, bag.y - plate.y);
      const lineX = 150 + Math.sign(bag.x - 150) * (104 * (182 - spot.y) / 105);
      expect(toBag, String(position)).toBeLessThan(toMound);
      expect(spot.y, String(position)).toBeLessThan(bag.y);
      expect(fromHome, String(position)).toBeGreaterThan(bagFromHome + 8);
      expect(Math.abs(spot.x - lineX), String(position)).toBeLessThan(10);
      expect(Math.abs(spot.x - lineX), String(position)).toBeGreaterThan(4);
    }
    const baselineY = (x: number) => 78 + Math.abs(x - 150);
    for (const position of [4, 6]) {
      const spot = FIELDER_SPOTS[position]!;
      expect(spot.y, String(position)).toBeLessThan(baselineY(spot.x));
      expect(spot.y, String(position)).toBeGreaterThan(FIELD_LANDMARKS.second.y);
    }
    expect(FIELDER_SPOTS[2]!.y).toBeGreaterThan(FIELD_LANDMARKS.home.y);
    expect(FIELDER_SPOTS[2]!.x).toBeGreaterThan(122);
    expect(FIELDER_SPOTS[2]!.x).toBeLessThan(178);
  });

  it('keeps every outfielder in the grass in front of the fence', () => {
    const fenceY = (x: number) => {
      const t = (x - 46) / 208;
      return 77 - 190 * t * (1 - t);
    };
    for (const position of [7, 8, 9, 11, 12, 13, 14, 15, 16]) {
      const spot = FIELDER_SPOTS[position]!;
      expect(spot.y - fenceY(spot.x), String(position)).toBeGreaterThan(14);
      expect(spot.x, String(position)).toBeGreaterThan(50);
      expect(spot.x, String(position)).toBeLessThan(250);
    }
    expect(FIELDER_SPOTS[9]!.x - FIELDER_SPOTS[7]!.x).toBeGreaterThan(120);
  });

  it('does not throw to a fielder the lineup does not have', () => {
    const plan = planFielding({
      eventType: 'ground_out',
      fieldingSequence: '6-3',
      landing: { x: 124, y: 101 },
      batted: true,
      flightSec: 0.95,
      fielders: fielders([6]),
    })!;
    expect(plan.moves.map((move) => move.position)).toEqual([6]);
    expect(plan.throws).toEqual([]);
  });

  it('uses a first name when two fielders share a last name', () => {
    const labels = fielderLabels([
      { playerId: 1, firstName: 'Tauno', lastName: 'Koppel' },
      { playerId: 2, firstName: 'Karl Marten', lastName: 'Koppel' },
      { playerId: 3, firstName: 'Geoffrey David', lastName: 'Thorpe' },
    ]);
    expect(labels.get(1)).toBe('Tauno');
    expect(labels.get(2)).toBe('Karl');
    expect(labels.get(3)).toBe('Thorpe');
  });

  it('keeps the defense that was on the field before a recorded position change', () => {
    const lineups: ReplayLineupPlayer[] = [
      player(6, 10, 'Cruz'),
      player(4, 20, 'Karl'),
      player(3, 30, 'Rolands'),
    ];
    lineups[0] = { ...lineups[0]!, position: 4 };
    lineups[1] = { ...lineups[1]!, position: 6 };
    const book = buildDefenseBook([
      { id: 1, eventNumber: 1, eventType: 'ground_out', eventDetail: null, half: 'top' },
      {
        id: 2,
        eventNumber: 2,
        eventType: 'substitution',
        half: 'top',
        eventDetail: JSON.stringify({
          kind: 'position_swap',
          changes: [
            { playerId: 10, firstName: 'Cruz', lastName: 'Cruz', oldPosition: 6, newPosition: 4 },
            { playerId: 20, firstName: 'Karl', lastName: 'Karl', oldPosition: 4, newPosition: 6 },
          ],
        }),
      },
      { id: 3, eventNumber: 3, eventType: 'ground_out', eventDetail: null, half: 'top' },
    ], { homeTeamId: 1, awayTeamId: 2, lineups });
    expect(book.fieldersAt(1, 'top').find((fielder) => fielder.position === 6)?.playerId).toBe(10);
    expect(book.fieldersAt(3, 'top').find((fielder) => fielder.position === 6)?.playerId).toBe(20);
    expect(book.fieldersBefore(2, 'top').find((fielder) => fielder.position === 6)?.playerId).toBe(10);
    expect(book.fieldersAt(2, 'top').find((fielder) => fielder.position === 6)?.playerId).toBe(20);
  });
});
