import { describe, expect, it } from 'vitest';
import {
  buildTrajectory,
  fieldToScreen,
  markerShape,
  maxLift,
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
});
