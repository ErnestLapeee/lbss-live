import { describe, expect, it } from 'vitest';
import {
  buildTrajectory,
  buildTrajectory3D,
  fieldToScreen,
  fieldToWorld,
  markerShape,
  maxLift,
  maxWorldHeight,
  sprayHitDetail,
  sprayHitFromRecord,
  sprayResult,
  trajectoryKind,
  type SprayChartHit,
} from './spray-chart-geometry';

function hit(partial: Partial<SprayChartHit> & Pick<SprayChartHit, 'hitType'>): SprayChartHit {
  return {
    hitLocationX: 170,
    hitLocationY: 60,
    hitHardness: 'medium',
    eventType: 'single',
    isOut: false,
    ...partial,
  };
}

describe('spray chart trajectories', () => {
  it('does not invent an arc when the batted-ball type is missing', () => {
    expect(trajectoryKind(null)).toBe('none');
    expect(trajectoryKind(undefined)).toBe('none');
    expect(trajectoryKind('')).toBe('none');
    expect(trajectoryKind('bunt')).toBe('none');
    expect(buildTrajectory(hit({ hitType: null }))).toBeNull();
    expect(markerShape(null)).toBe('circle');
  });

  it('keeps the landing spot on the recorded coordinate', () => {
    const ball = hit({ hitType: 'fly_ball', hitLocationX: 188.1, hitLocationY: 79.3 });
    const trajectory = buildTrajectory(ball);
    expect(trajectory).not.toBeNull();
    const end = trajectory!.ground[trajectory!.ground.length - 1];
    const recorded = fieldToScreen(ball.hitLocationX, ball.hitLocationY);
    expect(end.x).toBeCloseTo(recorded.x, 5);
    expect(end.y).toBeCloseTo(recorded.y, 5);
    const airEnd = trajectory!.air[trajectory!.air.length - 1];
    expect(airEnd.x).toBeCloseTo(recorded.x, 5);
    expect(airEnd.y).toBeCloseTo(recorded.y, 5);

    for (const hitType of ['line_drive', 'grounder', 'pop_up'] as const) {
      const path = buildTrajectory(hit({ hitType, hitLocationX: ball.hitLocationX, hitLocationY: ball.hitLocationY }))!;
      const landed = path.air[path.air.length - 1];
      expect(landed.x, hitType).toBeCloseTo(recorded.x, 4);
      expect(landed.y, hitType).toBeCloseTo(recorded.y, 4);
    }
  });

  it('draws a high fly, a flatter line drive, and a ground path', () => {
    const spot = { hitLocationX: 192.9, hitLocationY: 54.6 };
    const fly = buildTrajectory(hit({ ...spot, hitType: 'fly_ball' }))!;
    const line = buildTrajectory(hit({ ...spot, hitType: 'line_drive' }))!;
    const ground = buildTrajectory(hit({ ...spot, hitType: 'grounder' }))!;
    const flyLift = maxLift(fly);
    const lineLift = maxLift(line);
    const groundLift = maxLift(ground);
    expect(flyLift).toBeGreaterThan(lineLift * 2);
    expect(lineLift).toBeGreaterThan(groundLift * 3);
    expect(groundLift).toBeLessThan(3);
    expect(markerShape('fly_ball')).toBe('circle');
    expect(markerShape('line_drive')).toBe('diamond');
    expect(markerShape('grounder')).toBe('square');
  });

  it('sends a pop-up higher than a fly to the same short spot', () => {
    const spot = { hitLocationX: 174.1, hitLocationY: 108 };
    const fly = maxLift(buildTrajectory(hit({ ...spot, hitType: 'fly_ball' }))!);
    const pop = maxLift(buildTrajectory(hit({ ...spot, hitType: 'pop_up' }))!);
    expect(pop).toBeGreaterThan(fly);
    expect(markerShape('pop_up')).toBe('circle');
  });

  it('still colors the result from the event, not the path', () => {
    expect(sprayResult('double')).toBe('hit');
    expect(sprayResult('fly_out')).toBe('out');
    expect(sprayResult('error')).toBe('error');
  });

  it('describes the game, inning, count, and pitcher for one ball', () => {
    const detail = sprayHitDetail({
      ...hit({ hitType: 'line_drive', hitHardness: 'hard', eventType: 'double' }),
      awayTeam: 'Riga',
      homeTeam: 'Liepaja',
      playedOn: '2026-06-14T15:00:00.000Z',
      inning: 4,
      half: 'bot',
      balls: 2,
      strikes: 1,
      pitcherName: 'Anna Berzina',
    });
    expect(detail.title).toBe('Double, line drive, hard');
    expect(detail.lines).toEqual([
      'Riga at Liepaja',
      '14 Jun 2026',
      'Bottom 4',
      'Count 2–1',
      'Pitcher Anna Berzina',
    ]);
  });

  it('reads a spray row from either the player or the team query', () => {
    const ball = sprayHitFromRecord({
      hit_location_x: '188.1',
      hit_location_y: '79.3',
      hit_type: 'grounder',
      hit_hardness: 'soft',
      event_type: 'single',
      outs_recorded: 0,
      game_id: 80,
      away_team: 'Away',
      home_team: 'Home',
      pitcher_first: 'Janis',
      pitcher_last: 'Ozols',
      balls: 0,
      strikes: 2,
      inning: 1,
      half: 'top',
    });
    expect(ball.hitLocationX).toBe(188.1);
    expect(ball.gameId).toBe(80);
    expect(ball.pitcherName).toBe('Janis Ozols');
    expect(ball.balls).toBe(0);
    expect(ball.isOut).toBe(false);
    expect(sprayHitFromRecord({
      hitLocationX: 10,
      hitLocationY: 20,
      eventType: 'fly_out',
      outsRecorded: 1,
      pitcherName: 'Already Named',
    }).pitcherName).toBe('Already Named');
  });
});

describe('spray chart 3D trajectories', () => {
  it('does not invent a path when the batted-ball type is missing', () => {
    expect(buildTrajectory3D(hit({ hitType: null }))).toBeNull();
    expect(buildTrajectory3D(hit({ hitType: 'bunt' }))).toBeNull();
  });

  it('lands on the recorded spot for every batted-ball type', () => {
    const ball = hit({ hitType: 'fly_ball', hitLocationX: 188.1, hitLocationY: 79.3 });
    const recorded = fieldToWorld(ball.hitLocationX, ball.hitLocationY);
    for (const hitType of ['fly_ball', 'pop_up', 'line_drive', 'grounder'] as const) {
      const path = buildTrajectory3D(hit({ hitType, hitLocationX: ball.hitLocationX, hitLocationY: ball.hitLocationY }))!;
      const landed = path.points[path.points.length - 1];
      const track = path.ground[path.ground.length - 1];
      expect(landed.x, hitType).toBeCloseTo(recorded.x, 5);
      expect(landed.z, hitType).toBeCloseTo(recorded.z, 5);
      expect(landed.y, hitType).toBeCloseTo(0, 5);
      expect(track.x, hitType).toBeCloseTo(recorded.x, 5);
      expect(track.z, hitType).toBeCloseTo(recorded.z, 5);
    }
  });

  it('puts first base on the batter\'s right when looking out from home plate', () => {
    const home = fieldToWorld(150, 183);
    const first = fieldToWorld(202, 130);
    const third = fieldToWorld(98, 130);
    const second = fieldToWorld(150, 78);
    expect(first.x).toBeLessThan(home.x);
    expect(third.x).toBeGreaterThan(home.x);
    expect(second.z).toBeGreaterThan(home.z);
    expect(first.z).toBeCloseTo(third.z, 5);
  });

  it('puts a fly well above a line drive and keeps a ground ball on the field', () => {
    const spot = { hitLocationX: 192.9, hitLocationY: 54.6 };
    const fly = maxWorldHeight(buildTrajectory3D(hit({ ...spot, hitType: 'fly_ball' }))!);
    const line = maxWorldHeight(buildTrajectory3D(hit({ ...spot, hitType: 'line_drive' }))!);
    const ground = maxWorldHeight(buildTrajectory3D(hit({ ...spot, hitType: 'grounder' }))!);
    expect(fly).toBeGreaterThan(line * 4);
    expect(line).toBeGreaterThan(ground * 3);
    expect(ground).toBeLessThan(0.12);
  });

  it('sends a pop-up higher than a fly to the same short spot', () => {
    const spot = { hitLocationX: 174.1, hitLocationY: 108 };
    const fly = maxWorldHeight(buildTrajectory3D(hit({ ...spot, hitType: 'fly_ball' }))!);
    const pop = maxWorldHeight(buildTrajectory3D(hit({ ...spot, hitType: 'pop_up' }))!);
    expect(pop).toBeGreaterThan(fly * 1.6);
  });
});
