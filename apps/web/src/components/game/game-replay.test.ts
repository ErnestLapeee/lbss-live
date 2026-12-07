import { describe, expect, it } from 'vitest';
import { batterBoxPoint, FIELD_LANDMARKS, FIELDER_SPOTS, HOME_PLATE } from '@/components/stats/ballpark-3d';
import { fieldToWorld, maxWorldHeight, buildTrajectory3D } from '@/components/stats/spray-chart-geometry';
import { buildReplayScript, firstFielder, pitchDelivery, runnerPace, standingPoint, type ReplayLineupPlayer, type ReplaySource } from './game-replay';

function event(partial: Partial<ReplaySource> & Pick<ReplaySource, 'id' | 'eventType'>): ReplaySource {
  return {
    eventNumber: partial.id,
    inning: 1,
    half: 'top',
    batterId: null,
    batterName: null,
    eventDetail: null,
    fieldingSequence: null,
    runsScored: 0,
    outsRecorded: 0,
    runnerFirstId: null,
    runnerSecondId: null,
    runnerThirdId: null,
    runnersScored: [],
    ...partial,
  };
}

describe('game replay', () => {
  it('records historical count, bases, score and half transitions for the scorebug', () => {
    const script = buildReplayScript([
      event({ id: 1, eventType: 'pitch', eventDetail: 'ball', batterId: 7 }),
      event({ id: 2, eventType: 'single', batterId: 7, runnerFirstId: 7 }),
      event({ id: 3, eventType: 'home_run', batterId: 9, runnersScored: [7, 9], runsScored: 2 }),
      event({ id: 4, eventType: 'triple_play', outsRecorded: 3, batterId: 11 }),
      event({ id: 5, eventType: 'adjust_score', half: 'bot', eventDetail: '{"homeDelta":1,"awayDelta":0}' }),
    ]);
    const [pitch, single, homer, lastOut, correction] = script.plays.flatMap((play) => play.beats);
    expect(pitch?.situation.before).toMatchObject({ balls: 0, awayScore: 0 });
    expect(pitch?.situation.after).toMatchObject({ balls: 1, awayScore: 0 });
    expect(single?.situation.after).toMatchObject({ balls: 0, bases: { first: 7 } });
    expect(homer?.situation.before).toMatchObject({ awayScore: 0, bases: { first: 7 } });
    expect(homer?.situation.after).toMatchObject({ awayScore: 2, bases: { first: null } });
    expect(lastOut?.situation.before).toMatchObject({ half: 'top' });
    expect(lastOut?.situation.after).toMatchObject({ half: 'bot', outs: 0 });
    expect(correction?.situation.after).toMatchObject({ half: 'bot', awayScore: 2, homeScore: 1 });
  });

  it('delivers a pitch straight to the plate, low, with no invented break', () => {
    const points = pitchDelivery();
    expect(points[0]?.x).toBeCloseTo(0, 5);
    expect(points[points.length - 1]?.x).toBeCloseTo(0, 5);
    expect(points[points.length - 1]!.z).toBeLessThan(points[0]!.z);
    const peak = Math.max(...points.map((point) => point.y));
    expect(peak).toBeGreaterThan(0.05);
    expect(peak).toBeLessThan(0.4);
  });

  it('plays pitches and the result as one play, in event order', () => {
    const script = buildReplayScript([
      event({ id: 2, eventType: 'pitch', eventDetail: 'strike', batterId: 7, batterName: 'Ada Stone' }),
      event({ id: 1, eventType: 'pitch', eventDetail: 'ball', batterId: 7, batterName: 'Ada Stone' }),
      event({
        id: 3,
        eventType: 'single',
        batterId: 7,
        batterName: 'Ada Stone',
        hitType: 'line_drive',
        hitLocationX: '188.0',
        hitLocationY: '80.0',
        runnerFirstId: 7,
        runnerFirstName: 'Ada Stone',
      }),
    ]);
    expect(script.plays).toHaveLength(1);
    expect(script.plays[0]?.beats.map((beat) => beat.caption)).toEqual(['Ball', 'Strike', 'Ada Stone singles']);
    expect(script.plays[0]?.title).toBe('Ada Stone singles');
    const ball = script.plays[0]?.beats[2]?.ball;
    expect(ball?.type).toBe('path');
    if (ball?.type === 'path') {
      expect(ball.marker).toBe(true);
      expect(ball.color).toBe('#22c55e');
      const recorded = fieldToWorld(188, 80, 0);
      const landed = ball.points[ball.points.length - 1]!;
      expect(landed.x).toBeCloseTo(recorded.x, 5);
      expect(landed.z).toBeCloseTo(recorded.z, 5);
      expect(landed.y).toBeCloseTo(0, 5);
    }
  });

  it('keeps fly, line, and ground heights on the same rules as the spray chart', () => {
    const spot = { hitLocationX: 192.9, hitLocationY: 54.6 };
    const script = buildReplayScript([
      event({ id: 1, eventType: 'single', hitType: 'fly_ball', ...spot, runnerFirstId: 1, batterId: 1, batterName: 'A' }),
      event({ id: 2, eventType: 'single', hitType: 'line_drive', ...spot, inning: 2, runnerFirstId: 2, batterId: 2, batterName: 'B' }),
      event({ id: 3, eventType: 'single', hitType: 'grounder', ...spot, inning: 3, runnerFirstId: 3, batterId: 3, batterName: 'C' }),
    ]);
    const height = (index: number) => {
      const ball = script.plays[index]?.beats[0]?.ball;
      if (ball?.type !== 'path') throw new Error('expected a path');
      return Math.max(...ball.points.map((point) => point.y));
    };
    const fly = buildTrajectory3D({ ...spot, hitType: 'fly_ball' })!;
    const line = buildTrajectory3D({ ...spot, hitType: 'line_drive' })!;
    const ground = buildTrajectory3D({ ...spot, hitType: 'grounder' })!;
    expect(height(0)).toBeCloseTo(maxWorldHeight(fly), 5);
    expect(height(0)).toBeGreaterThan(height(1));
    expect(height(1)).toBeGreaterThan(height(2));
    expect(height(2)).toBeLessThan(0.2);
    const balls = [0, 1, 2].map((index) => {
      const ball = script.plays[index]?.beats[0]?.ball;
      if (ball?.type !== 'path') throw new Error('expected a path');
      return ball;
    });
    expect(balls[0]).toMatchObject({ kind: 'fly', hitType: 'fly_ball', color: '#22c55e' });
    expect(balls[1]).toMatchObject({ kind: 'line', hitType: 'line_drive' });
    expect(balls[2]).toMatchObject({ kind: 'ground', hitType: 'grounder' });
    expect(balls[0]!.points).toEqual(fly.points);
    expect(balls[0]!.ground).toEqual(fly.ground);
    expect(balls[1]!.points).toEqual(line.points);
    expect(balls[2]!.points).toEqual(ground.points);
    expect(balls[2]!.ground).toEqual(ground.ground);
  });

  it('sends a single to first and a double on through second, counterclockwise from above', () => {
    const home = fieldToWorld(FIELD_LANDMARKS.home.x, FIELD_LANDMARKS.home.y);
    const first = standingPoint('first');
    const second = standingPoint('second');
    const third = standingPoint('third');
    expect(first).toEqual(fieldToWorld(FIELD_LANDMARKS.first.x, FIELD_LANDMARKS.first.y, 0));
    expect(second).toEqual(fieldToWorld(FIELD_LANDMARKS.second.x, FIELD_LANDMARKS.second.y, 0));
    expect(third).toEqual(fieldToWorld(FIELD_LANDMARKS.third.x, FIELD_LANDMARKS.third.y, 0));
    expect(first.x).toBeLessThan(home.x);
    expect(third.x).toBeGreaterThan(home.x);
    expect(second.z).toBeGreaterThan(home.z);

    const screen = (point: { x: number; z: number }) => ({ x: -point.x, y: point.z });
    const ring = [screen(home), screen(first), screen(second), screen(third)];
    let area = 0;
    for (let index = 0; index < ring.length; index++) {
      const a = ring[index]!;
      const b = ring[(index + 1) % ring.length]!;
      area += a.x * b.y - b.x * a.y;
    }
    expect(area).toBeGreaterThan(0);

    const single = buildReplayScript([
      event({ id: 1, eventType: 'single', batterId: 1, batterName: 'A', runnerFirstId: 1 }),
    ]).plays[0]!.beats[0]!.runners[0]!;
    const start = single.points[0]!;
    const end = single.points[single.points.length - 1]!;
    expect(Math.hypot(end.x - first.x, end.z - first.z)).toBeLessThan(0.05);
    expect(Math.hypot(end.x - third.x, end.z - third.z)).toBeGreaterThan(2);
    expect(end.x).toBeLessThan(start.x);
    expect(single.steps).toBe(1);

    const double = buildReplayScript([
      event({ id: 2, eventType: 'double', batterId: 2, batterName: 'B', runnerSecondId: 2, inning: 2 }),
    ]).plays[0]!.beats[0]!.runners[0]!;
    expect(double.steps).toBe(2);
    const doubleEnd = double.points[double.points.length - 1]!;
    expect(Math.hypot(doubleEnd.x - second.x, doubleEnd.z - second.z)).toBeLessThan(0.05);
    const passedFirst = double.points.some((point) => Math.hypot(point.x - first.x, point.z - first.z) < 1.2);
    const passedThird = double.points.some((point) => Math.hypot(point.x - third.x, point.z - third.z) < 1.2);
    expect(passedFirst).toBe(true);
    expect(passedThird).toBe(false);
  });

  it('stands a runner on the bag and a batter in the box beside the plate', () => {
    const plate = fieldToWorld(HOME_PLATE.x, HOME_PLATE.y, 0);
    const leftBox = fieldToWorld(batterBoxPoint('L').x, batterBoxPoint('L').y, 0);
    const rightBox = fieldToWorld(batterBoxPoint('R').x, batterBoxPoint('R').y, 0);
    const defaultBox = fieldToWorld(batterBoxPoint(null).x, batterBoxPoint(null).y, 0);
    expect(leftBox.x).toBeLessThan(plate.x);
    expect(rightBox.x).toBeGreaterThan(plate.x);
    expect(defaultBox).toEqual(rightBox);
    expect(Math.hypot(leftBox.x - plate.x, leftBox.z - plate.z)).toBeGreaterThan(0.4);
    expect(Math.hypot(rightBox.x - plate.x, rightBox.z - plate.z)).toBeGreaterThan(0.4);

    const lefty = buildReplayScript([
      event({ id: 1, eventType: 'single', batterId: 1, batterName: 'Lee', batterBats: 'L', runnerFirstId: 1 }),
    ]).plays[0]!.beats[0]!.runners[0]!;
    expect(lefty.points[0]).toEqual(leftBox);
    expect(lefty.points[lefty.points.length - 1]).toEqual(standingPoint('first'));

    const righty = buildReplayScript([
      event({ id: 2, eventType: 'single', batterId: 2, batterName: 'Ray', batterBats: 'R', runnerFirstId: 2, inning: 2 }),
    ]).plays[0]!.beats[0]!.runners[0]!;
    expect(righty.points[0]).toEqual(rightBox);

    const unknown = buildReplayScript([
      event({ id: 3, eventType: 'single', batterId: 3, batterName: 'Pat', runnerFirstId: 3, inning: 3 }),
    ]).plays[0]!.beats[0]!.runners[0]!;
    expect(unknown.points[0]).toEqual(defaultBox);
  });

  it('stands the hitter in the box on their own side through the pitches', () => {
    const script = buildReplayScript([
      event({ id: 1, eventType: 'walk', batterId: 85, batterName: 'Timo Inkinen', runnerFirstId: 85, runnerFirstName: 'Timo Inkinen' }),
      event({ id: 2, eventType: 'pitch', eventDetail: 'ball', batterId: 7, batterName: 'Lee', batterBats: 'L' }),
      event({ id: 3, eventType: 'stolen_base', batterId: 85, batterName: 'Timo Inkinen', runnerSecondId: 85, runnerSecondName: 'Timo Inkinen' }),
      event({
        id: 4,
        eventType: 'single',
        batterId: 7,
        batterName: 'Lee',
        batterBats: 'L',
        hitType: 'line_drive',
        hitLocationX: 180,
        hitLocationY: 90,
        runnerFirstId: 7,
        runnerSecondId: 85,
      }),
    ]);
    const pitch = script.plays[1]!.beats[0]!;
    expect(pitch.batter).toEqual({ id: 7, name: 'Lee', bats: 'L' });
    expect(pitch.batterStays).toBe(true);
    const steal = script.plays[1]!.beats[1]!;
    expect(steal.batter).toEqual({ id: 7, name: 'Lee', bats: 'L' });
    expect(steal.batterStays).toBe(true);
    expect(steal.runners[0]).toMatchObject({ id: 85, action: 'run' });
    const result = script.plays[1]!.beats[2]!;
    expect(result.batter).toEqual({ id: 7, name: 'Lee', bats: 'L' });
    expect(result.batterStays).toBe(false);
    expect(result.runners[0]!.points[0]).toEqual(fieldToWorld(batterBoxPoint('L').x, batterBoxPoint('L').y, 0));

    const righty = buildReplayScript([
      event({ id: 1, eventType: 'pitch', eventDetail: 'strike', batterId: 8, batterName: 'Ray', batterBats: 'R', inning: 2 }),
      event({ id: 2, eventType: 'fly_out', batterId: 8, batterName: 'Ray', batterBats: 'R', hitType: 'fly_ball', hitLocationX: 150, hitLocationY: 60, fieldingSequence: '8', outsRecorded: 1, inning: 2 }),
    ]).plays[0]!;
    expect(righty.beats[0]!.batter).toEqual({ id: 8, name: 'Ray', bats: 'R' });
    expect(righty.beats[1]!.batter).toEqual({ id: 8, name: 'Ray', bats: 'R' });
    expect(righty.beats[1]!.batterStays).toBe(false);
    expect(righty.beats[1]!.runners).toEqual([]);
  });

  it('sends a ball with no landing spot toward the named fielder and does not drop a marker', () => {
    expect(firstFielder('1-3')).toBe(1);
    expect(firstFielder('E6')).toBe(6);
    expect(firstFielder(null)).toBeNull();
    const script = buildReplayScript([
      event({
        id: 1,
        eventType: 'ground_out',
        batterId: 4,
        batterName: 'Bo Lang',
        hitType: 'grounder',
        fieldingSequence: '1-3',
        outsRecorded: 1,
      }),
    ]);
    const ball = script.plays[0]?.beats[0]?.ball;
    expect(ball?.type).toBe('path');
    if (ball?.type !== 'path') return;
    expect(ball.marker).toBe(false);
    expect(ball.landing).toBeNull();
    expect(ball.color).toBe('#ef4444');
    const fielder = fieldToWorld(FIELDER_SPOTS[1]!.x, FIELDER_SPOTS[1]!.y, 0);
    const plate = fieldToWorld(FIELD_LANDMARKS.home.x, FIELD_LANDMARKS.home.y, 0);
    const landed = ball.points[ball.points.length - 1]!;
    const fromFielder = Math.hypot(landed.x - fielder.x, landed.z - fielder.z);
    const fromPlate = Math.hypot(landed.x - plate.x, landed.z - plate.z);
    const span = Math.hypot(fielder.x - plate.x, fielder.z - plate.z);
    expect(fromFielder).toBeGreaterThan(0.8);
    expect(fromFielder + fromPlate).toBeCloseTo(span, 1);
    const runner = script.plays[0]?.beats[0]?.runners[0];
    expect(runner).toMatchObject({ id: 4, action: 'out', goal: 'first', steps: 1 });
    const bag = fieldToWorld(FIELD_LANDMARKS.first.x, FIELD_LANDMARKS.first.y, 0);
    const stopped = runner!.points.at(-1)!;
    const traveled = Math.hypot(stopped.x - runner!.points[0]!.x, stopped.z - runner!.points[0]!.z);
    const full = Math.hypot(bag.x - runner!.points[0]!.x, bag.z - runner!.points[0]!.z);
    expect(traveled / full).toBeGreaterThan(0.75);
    expect(traveled / full).toBeLessThan(0.85);
    expect(Math.hypot(bag.x - stopped.x, bag.z - stopped.z)).toBeGreaterThan(0.3);
  });

  it('does not send a fly-out batter down the line', () => {
    const script = buildReplayScript([
      event({
        id: 1,
        eventType: 'fly_out',
        batterId: 4,
        batterName: 'Bo Lang',
        hitType: 'fly_ball',
        hitLocationX: 150,
        hitLocationY: 60,
        fieldingSequence: '8',
        outsRecorded: 1,
      }),
    ]);
    expect(script.plays[0]?.beats[0]?.runners).toEqual([]);
  });

  it('uses a text beat when a play has no location and no fielder', () => {
    const script = buildReplayScript([
      event({ id: 1, eventType: 'other_out', batterId: 4, batterName: 'Bo Lang', outsRecorded: 1 }),
    ]);
    expect(script.plays[0]?.beats[0]?.ball.type).toBe('hidden');
    expect(script.plays[0]?.beats[0]?.runners).toEqual([]);
    expect(script.plays[0]?.title.length).toBeGreaterThan(0);
  });

  it('shows one pitch for a strikeout that was saved without pitch events', () => {
    const script = buildReplayScript([
      event({ id: 1, eventType: 'strikeout_looking', batterId: 9, batterName: 'Cam Diaz', outsRecorded: 1 }),
    ]);
    expect(script.plays[0]?.beats[0]?.ball.type).toBe('pitch');
  });

  it('does not add an extra pitch when the strikeout already has pitches', () => {
    const script = buildReplayScript([
      event({ id: 1, eventType: 'pitch', eventDetail: 'strike', batterId: 9, batterName: 'Cam Diaz' }),
      event({ id: 2, eventType: 'strikeout_looking', batterId: 9, batterName: 'Cam Diaz', outsRecorded: 1 }),
    ]);
    expect(script.plays).toHaveLength(1);
    expect(script.plays[0]?.beats.map((beat) => beat.ball.type)).toEqual(['pitch', 'hidden']);
  });

  it('moves only the runners the events record', () => {
    const script = buildReplayScript([
      event({
        id: 1,
        eventType: 'walk',
        batterId: 85,
        batterName: 'Timo Inkinen',
        runnerFirstId: 85,
        runnerFirstName: 'Timo Inkinen',
      }),
      event({
        id: 2,
        eventType: 'stolen_base',
        batterId: 85,
        batterName: 'Timo Inkinen',
        eventDetail: 'stolen base: T. Inkinen to 2nd',
        runnerSecondId: 85,
        runnerSecondName: 'Timo Inkinen',
      }),
      event({
        id: 3,
        eventType: 'advance',
        batterId: 85,
        batterName: 'Timo Inkinen',
        eventDetail: 'T. Inkinen: advance to second',
        runnerSecondId: 85,
        runnerSecondName: 'Timo Inkinen',
      }),
    ]);
    const walk = script.plays[0]?.beats[0]?.runners ?? [];
    expect(walk).toHaveLength(1);
    expect(walk[0]).toMatchObject({ id: 85, action: 'run' });
    expect(walk[0]!.steps).toBe(1);

    const steal = script.plays[1]?.beats[0];
    expect(steal?.ball.type).toBe('hidden');
    expect(steal?.runners).toHaveLength(1);
    expect(steal?.runners[0]).toMatchObject({ id: 85, action: 'run', steps: 1 });
    expect(steal?.basesAfter.second?.id).toBe(85);
    expect(steal?.basesAfter.first).toBeNull();

    const sameBase = script.plays[2]?.beats[0];
    expect(sameBase?.runners).toEqual([]);
    expect(sameBase?.basesAfter.second?.id).toBe(85);
  });

  it('throws from the catcher and stops a caught runner short of the bag', () => {
    const home: ReplayLineupPlayer[] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((position) => ({
      playerId: position,
      teamId: 1,
      position,
      isActive: true,
      firstName: 'Home',
      lastName: `Pos${position}`,
    }));
    const script = buildReplayScript([
      event({
        id: 1,
        eventType: 'walk',
        batterId: 85,
        batterName: 'Timo Inkinen',
        runnerFirstId: 85,
        runnerFirstName: 'Timo Inkinen',
      }),
      event({
        id: 2,
        eventType: 'caught_stealing',
        batterId: 85,
        batterName: 'Timo Inkinen',
        outsRecorded: 1,
      }),
    ], { homeTeamId: 1, awayTeamId: 2, lineups: home });
    const beat = script.plays[1]!.beats[0]!;
    expect(beat.ball.type).toBe('hidden');
    expect(beat.runners).toHaveLength(1);
    expect(beat.runners[0]).toMatchObject({ id: 85, action: 'out', goal: 'second', steps: 1 });
    const bag = fieldToWorld(FIELD_LANDMARKS.second.x, FIELD_LANDMARKS.second.y, 0);
    const stopped = beat.runners[0]!.points.at(-1)!;
    expect(Math.hypot(bag.x - stopped.x, bag.z - stopped.z)).toBeGreaterThan(0.25);
    expect(beat.throws).toHaveLength(1);
    const catcher = fieldToWorld(FIELDER_SPOTS[2]!.x, FIELDER_SPOTS[2]!.y, 0);
    expect(beat.throws[0]!.from.x).toBeCloseTo(catcher.x, 4);
    expect(beat.throws[0]!.from.z).toBeCloseTo(catcher.z, 4);
    expect(beat.throws[0]!.to.x).toBeCloseTo(bag.x, 4);
    expect(beat.throws[0]!.to.z).toBeCloseTo(bag.z, 4);
    expect(beat.throws[0]!.start).toBeGreaterThan(0.15);
    expect(beat.throws[0]!.end).toBeLessThan(0.9);
    expect(beat.runners[0]!.retireAt).toBeCloseTo(beat.throws[0]!.end, 5);
    expect(beat.fielderMoves.map((move) => move.position)).toEqual([6]);
    expect(beat.fielderMoves[0]?.result).toBe('out');
  });

  it('colors an error blue and sends the scorer home from the base they occupied', () => {
    const script = buildReplayScript([
      event({
        id: 1,
        eventType: 'single',
        batterId: 85,
        batterName: 'Timo Inkinen',
        runnerFirstId: 85,
        runnerFirstName: 'Timo Inkinen',
      }),
      event({
        id: 2,
        eventType: 'error',
        batterId: 18,
        batterName: 'Nils Berg',
        hitType: 'grounder',
        hitLocationX: 120,
        hitLocationY: 100,
        fieldingSequence: 'E5',
        runnerSecondId: 18,
        runnersScored: [85],
        runnersScoredNames: ['Timo Inkinen'],
        runsScored: 1,
      }),
    ]);
    const ball = script.plays[1]?.beats[0]?.ball;
    expect(ball?.type).toBe('path');
    if (ball?.type === 'path') expect(ball.color).toBe('#3b82f6');
    const runners = script.plays[1]?.beats[0]?.runners ?? [];
    expect(runners.map((runner) => [runner.id, runner.action]).sort()).toEqual([[18, 'run'], [85, 'score']]);
    expect(runners.find((runner) => runner.id === 85)?.steps).toBe(3);
    const arrived = runners.find((runner) => runner.id === 85)!.points.at(-1)!;
    const plate = fieldToWorld(HOME_PLATE.x, HOME_PLATE.y, 0);
    expect(arrived.x).toBeCloseTo(plate.x, 5);
    expect(arrived.z).toBeCloseTo(plate.z, 5);
    expect(arrived.y).toBeCloseTo(0, 5);
  });

  it('starts the next half with the bases clear after three outs', () => {
    const out = (id: number, batterId: number) => event({
      id,
      eventType: 'strikeout_looking',
      batterId,
      batterName: `Batter ${batterId}`,
      outsRecorded: 1,
    });
    const script = buildReplayScript([
      out(1, 1),
      out(2, 2),
      out(3, 3),
      event({
        id: 4,
        eventType: 'single',
        half: 'bot',
        batterId: 23,
        batterName: 'Dee Camp',
        hitType: 'fly_ball',
        hitLocationX: 150,
        hitLocationY: 40,
        runnerFirstId: 23,
      }),
    ]);
    expect(script.plays[3]?.half).toBe('bot');
    expect(script.plays[3]?.beats[0]?.basesBefore).toEqual({ first: null, second: null, third: null });
    expect(script.plays[3]?.beats[0]?.basesAfter.first?.id).toBe(23);
  });

  it('keeps a pinch runner on the base instead of clearing it', () => {
    const script = buildReplayScript([
      event({
        id: 1,
        eventType: 'walk',
        batterId: 10,
        batterName: 'Old Runner',
        runnerFirstId: 10,
        runnerFirstName: 'Old Runner',
      }),
      event({
        id: 2,
        eventType: 'substitution',
        eventDetail: JSON.stringify({ kind: 'player_change', outPlayerId: 10, inPlayerId: 20, inName: 'New Runner', outName: 'Old Runner' }),
        runnerFirstId: null,
      }),
    ]);
    const sub = script.plays[1]?.beats[0];
    expect(sub?.basesBefore.first?.id).toBe(10);
    expect(sub?.basesAfter.first?.id).toBe(20);
    expect(sub?.basesAfter.first?.name).toBe('New Runner');
    expect(sub?.runners.map((runner) => runner.action).sort()).toEqual(['fade', 'place']);
  });

  it('keeps a stolen base that happens during an at-bat inside that play', () => {
    const script = buildReplayScript([
      event({
        id: 1,
        eventType: 'walk',
        batterId: 8,
        batterName: 'Rio',
        runnerFirstId: 8,
        runnerFirstName: 'Rio',
      }),
      event({ id: 2, eventType: 'pitch', eventDetail: 'ball', batterId: 2, batterName: 'Bea' }),
      event({
        id: 3,
        eventType: 'stolen_base',
        batterId: 8,
        batterName: 'Rio',
        eventDetail: 'stolen base: Rio to 2nd',
        runnerSecondId: 8,
        runnerSecondName: 'Rio',
      }),
      event({ id: 4, eventType: 'pitch', eventDetail: 'strike', batterId: 2, batterName: 'Bea' }),
      event({
        id: 5,
        eventType: 'fly_out',
        batterId: 2,
        batterName: 'Bea',
        hitType: 'fly_ball',
        hitLocationX: 160,
        hitLocationY: 50,
        fieldingSequence: '8',
        outsRecorded: 1,
        runnerSecondId: 8,
      }),
    ]);
    expect(script.plays).toHaveLength(2);
    expect(script.playIdByEventId.get(3)).toBe(script.plays[1]?.id);
    expect(script.plays[1]?.beats.map((beat) => beat.eventId)).toEqual([2, 3, 4, 5]);
    expect(script.plays[1]?.beats[1]?.runners[0]).toMatchObject({ id: 8, action: 'run', steps: 1 });
  });

  it('puts the named defense on the field and animates only the fielders in the sequence', () => {
    const home: ReplayLineupPlayer[] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((position) => ({
      playerId: position,
      teamId: 1,
      position,
      isActive: true,
      firstName: position === 6 ? 'Cruz' : 'Home',
      lastName: position === 6 ? 'Eversgerd' : `Pos${position}`,
    }));
    home[4] = { ...home[4]!, playerId: 16, firstName: 'Chad', lastName: 'Eversgerd' };
    home.push({
      playerId: 10,
      teamId: 1,
      position: 10,
      isActive: true,
      firstName: 'Dee',
      lastName: 'Hitter',
    });
    home.push({
      playerId: 11,
      teamId: 1,
      position: 11,
      isActive: true,
      firstName: 'Extra',
      lastName: 'Rover',
    });
    const away: ReplayLineupPlayer[] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((position) => ({
      playerId: 100 + position,
      teamId: 2,
      position,
      isActive: true,
      firstName: 'Away',
      lastName: `Pos${position}`,
    }));
    const context = { homeTeamId: 1, awayTeamId: 2, lineups: [...home, ...away] };
    const script = buildReplayScript([
      event({
        id: 1,
        eventType: 'ground_out',
        batterId: 50,
        batterName: 'Bo Lang',
        hitType: 'grounder',
        hitLocationX: 124.4,
        hitLocationY: 101,
        fieldingSequence: '6-3',
        outsRecorded: 1,
      }),
      event({
        id: 2,
        eventType: 'double_play',
        inning: 2,
        batterId: 51,
        batterName: 'Cam Diaz',
        hitType: 'grounder',
        hitLocationX: 130,
        hitLocationY: 100,
        fieldingSequence: '6-4-3',
        outsRecorded: 2,
      }),
      event({
        id: 3,
        eventType: 'error',
        inning: 3,
        batterId: 52,
        batterName: 'Marek Nurk',
        hitType: 'line_drive',
        hitLocationX: 94,
        hitLocationY: 87.8,
        fieldingSequence: '7',
      }),
      event({
        id: 4,
        eventType: 'single',
        inning: 4,
        batterId: 53,
        batterName: 'Ada Stone',
        hitType: 'line_drive',
        hitLocationX: 188,
        hitLocationY: 80,
        runnerFirstId: 53,
      }),
    ], context);

    const ground = script.plays[0]!.beats[0]!;
    expect(ground.fielders.map((fielder) => fielder.position).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 11]);
    const groundRunner = ground.runners.find((runner) => runner.id === 50);
    expect(groundRunner).toMatchObject({ action: 'out', goal: 'first' });
    expect(groundRunner?.retireAt).toBeCloseTo(Math.min(0.9, ground.throws[0]!.end), 5);
    expect(groundRunner!.retireAt!).toBeLessThanOrEqual(0.9);
    expect(ground.fielders.some((fielder) => fielder.position === 10)).toBe(false);
    expect(ground.fielders.find((fielder) => fielder.position === 6)?.name).toBe('Cruz');
    expect(ground.fielders.find((fielder) => fielder.position === 5)?.name).toBe('Chad');
    expect(ground.fielderMoves.map((move) => move.position)).toEqual([6, 3]);
    expect(ground.throws).toHaveLength(1);
    expect(ground.fielderMoves.find((move) => move.position === 3)?.result).toBe('out');
    if (ground.ball.type === 'path') {
      const clicked = fieldToWorld(124.4, 101, 0);
      const landed = ground.ball.points[ground.ball.points.length - 1]!;
      expect(landed.x).toBeCloseTo(clicked.x, 4);
      expect(landed.z).toBeCloseTo(clicked.z, 4);
      const shortstop = fieldToWorld(FIELDER_SPOTS[6]!.x, FIELDER_SPOTS[6]!.y, 0);
      expect(Math.hypot(landed.x - shortstop.x, landed.z - shortstop.z)).toBeGreaterThan(0.6);
      const chase = ground.fielderMoves.find((move) => move.position === 6)!;
      const arrived = chase.points[chase.points.length - 1]!;
      expect(arrived.x).toBeCloseTo(clicked.x, 4);
      expect(arrived.z).toBeCloseTo(clicked.z, 4);
      expect(ground.throws[0]!.from.x).toBeCloseTo(clicked.x, 4);
      expect(ground.throws[0]!.from.z).toBeCloseTo(clicked.z, 4);
      expect(ground.ballArrival).toBeLessThan(chase.end);
      expect(chase.end).toBeCloseTo(ground.throws[0]!.start, 5);
    }
    expect(ground.ball.type === 'path' && ground.ball.color).toBe('#ef4444');
    const extra = ground.fielders.find((fielder) => fielder.position === 11)!;
    const center = fieldToWorld(FIELDER_SPOTS[8]!.x, FIELDER_SPOTS[8]!.y, 0);
    expect(Math.hypot(extra.home.x - center.x, extra.home.z - center.z)).toBeGreaterThan(0.4);

    const twin = script.plays[1]!.beats[0]!;
    expect(twin.fielderMoves.map((move) => move.position)).toEqual([6, 4, 3]);
    expect(twin.throws).toHaveLength(2);
    expect(twin.throws[0]!.start).toBeLessThan(twin.throws[1]!.start);

    const misplay = script.plays[2]!.beats[0]!;
    expect(misplay.fielderMoves.map((move) => move.position)).toEqual([7]);
    expect(misplay.fielderMoves[0]?.result).toBe('error');
    expect(misplay.throws).toEqual([]);
    expect(misplay.ball.type === 'path' && misplay.ball.color).toBe('#3b82f6');

    const single = script.plays[3]!.beats[0]!;
    expect(single.fielderMoves).toEqual([]);
    expect(single.throws).toEqual([]);
    expect(single.fielders).toHaveLength(10);
    expect(single.ball.type === 'path' && single.ball.color).toBe('#22c55e');
  });

  it('times each runner at a steady pace and lets a home run trot the bases', () => {
    const single = buildReplayScript([
      event({ id: 1, eventType: 'single', batterId: 1, batterName: 'Ada', runnerFirstId: 1 }),
    ]).plays[0]!.beats[0]!.runners[0]!;
    expect(single.steps).toBe(1);
    expect(single.seconds).toBeCloseTo(2.6, 5);
    expect(single.seconds).toBeGreaterThan(1.35);

    const out = buildReplayScript([
      event({
        id: 1,
        eventType: 'ground_out',
        batterId: 4,
        batterName: 'Bo Lang',
        hitType: 'grounder',
        fieldingSequence: '6-3',
        outsRecorded: 1,
      }),
    ]).plays[0]!.beats[0]!.runners[0]!;
    expect(out.action).toBe('out');
    expect(out.seconds).toBeCloseTo(2.3, 5);
    expect(out.seconds).toBeGreaterThan(1.75);

    const home: ReplayLineupPlayer[] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((position) => ({
      playerId: position,
      teamId: 1,
      position,
      isActive: true,
      firstName: 'Home',
      lastName: `Pos${position}`,
    }));
    const script = buildReplayScript([
      event({
        id: 1,
        eventType: 'triple',
        batterId: 10,
        batterName: 'On Third',
        runnerThirdId: 10,
        runnerThirdName: 'On Third',
      }),
      event({
        id: 2,
        eventType: 'home_run',
        batterId: 20,
        batterName: 'Homer',
        hitType: 'fly_ball',
        hitLocationX: 150,
        hitLocationY: 20,
        fieldingSequence: '8',
        runnersScored: [10, 20],
        runnersScoredNames: ['On Third', 'Homer'],
        runsScored: 2,
      }),
    ], { homeTeamId: 1, awayTeamId: 2, lineups: home });
    const beat = script.plays[1]!.beats[0]!;
    const batter = beat.runners.find((runner) => runner.id === 20)!;
    const fromThird = beat.runners.find((runner) => runner.id === 10)!;
    expect(batter).toMatchObject({ action: 'score', steps: 4 });
    expect(fromThird).toMatchObject({ action: 'score', steps: 1 });
    expect(batter.seconds).toBeGreaterThanOrEqual(12);
    expect(batter.seconds).toBeGreaterThanOrEqual(13);
    expect(batter.seconds).toBeLessThan(14);
    expect(batter.seconds).toBeGreaterThan(fromThird.seconds * 4);
    expect(fromThird.seconds).toBeCloseTo(single.seconds, 5);
    expect(fromThird.seconds).toBeLessThan(batter.seconds / 3);
    expect(beat.motion).toBeGreaterThanOrEqual(batter.seconds);
    expect(beat.throws).toEqual([]);
    expect(beat.ballArrival).toBeGreaterThan(0);
    expect(beat.ballArrival).toBeLessThan(0.25);
    expect(beat.ballArrival * beat.motion).toBeCloseTo(2.05, 2);
    const chase = beat.fielderMoves.find((move) => move.position === 8)!;
    expect(chase.end * beat.motion).toBeCloseTo(2.5, 1);
    expect(chase.end * beat.motion).toBeLessThan(batter.seconds / 2);

    const middle = [0.35, 0.45, 0.55, 0.65].map((t) => runnerPace(t));
    const step = middle[1]! - middle[0]!;
    expect(middle[2]! - middle[1]!).toBeCloseTo(step, 4);
    expect(middle[3]! - middle[2]!).toBeCloseTo(step, 4);
    expect(step).toBeGreaterThan(0.09);
    expect(step).toBeLessThan(0.12);
    const smooth = (t: number) => t * t * (3 - 2 * t);
    expect(step).toBeLessThan(smooth(0.55) - smooth(0.45));
    expect(runnerPace(0)).toBe(0);
    expect(runnerPace(1)).toBeCloseTo(1, 5);
  });
});
