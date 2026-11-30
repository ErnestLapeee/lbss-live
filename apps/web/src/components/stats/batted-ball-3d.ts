import * as THREE from 'three';
import { BALLPARK_SURFACE, liftPoint, ribbonGeometry } from './ballpark-3d';
import {
  markerShape,
  markerWorldRadius,
  type Trajectory3D,
  type WorldPoint,
} from './spray-chart-geometry';

/** Same polyline the spray chart tubes follow, so a replay arc is not a second curve. */
class PolylineCurve extends THREE.Curve<THREE.Vector3> {
  readonly points: THREE.Vector3[];

  constructor(points: THREE.Vector3[]) {
    super();
    this.points = points;
  }

  getPoint(t: number, optionalTarget?: THREE.Vector3): THREE.Vector3 {
    const target = optionalTarget ?? new THREE.Vector3();
    const pts = this.points;
    const last = pts.length - 1;
    if (last <= 0) return target.copy(pts[0] ?? new THREE.Vector3());
    const scaled = THREE.MathUtils.clamp(t, 0, 1) * last;
    const index = Math.min(last - 1, Math.floor(scaled));
    return target.lerpVectors(pts[index]!, pts[index + 1]!, scaled - index);
  }
}

export interface BattedBallDraw {
  trajectory: Trajectory3D | null;
  landing: WorldPoint;
  color: string;
  hitType: string | null | undefined;
  hitHardness: string | null | undefined;
  showMarker: boolean;
  label?: string;
  hitIndex?: number;
}

type TrackGeometry = (geometry: THREE.BufferGeometry) => THREE.BufferGeometry;
type ColorMaterial = (hex: string) => THREE.Material;
type TrackMaterial = <T extends THREE.Material>(material: T) => T;

/**
 * The spray chart's batted ball: a fly, pop-up, or line drive is a tube along
 * `buildTrajectory3D`, with a dashed track on the ground; a ground ball is only
 * that dashed track. The marker shape and result color are the chart's too.
 * Returns the meshes a pointer can name.
 */
export function addBattedBall(
  parent: THREE.Object3D,
  ball: BattedBallDraw,
  trackGeometry: TrackGeometry,
  ballMaterial: ColorMaterial,
  dashMaterial: ColorMaterial,
  outlineMaterial: THREE.Material,
  trackMaterial: TrackMaterial,
  include?: (point: THREE.Vector3) => void,
): THREE.Object3D[] {
  const pickables: THREE.Object3D[] = [];
  const { trajectory, landing, color, label, hitIndex } = ball;
  const tag = (object: THREE.Object3D) => {
    if (label) object.userData.label = label;
    if (hitIndex != null) object.userData.hitIndex = hitIndex;
  };

  if (trajectory) {
    const air = trajectory.points.map((point) => {
      const placed = liftPoint(point, 0.03);
      include?.(placed);
      return placed;
    });
    const ground = trajectory.ground.map((point) => liftPoint(point, 0.04));
    if (trajectory.kind === 'ground') {
      const mesh = new THREE.Mesh(trackGeometry(ribbonGeometry(ground, 0.22, false)), trackMaterial(new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
      })));
      tag(mesh);
      parent.add(mesh);
      pickables.push(mesh);
      const visible = new THREE.Mesh(trackGeometry(ribbonGeometry(ground, 0.055, true)), ballMaterial(color));
      tag(visible);
      parent.add(visible);
      pickables.push(visible);
    } else {
      const radius = trajectory.kind === 'line' ? 0.05 : trajectory.kind === 'pop' ? 0.068 : 0.078;
      const curve = new PolylineCurve(air);
      const segments = Math.max(12, air.length);
      parent.add(new THREE.Mesh(
        trackGeometry(new THREE.TubeGeometry(curve, segments, radius + 0.02, 7, false)),
        outlineMaterial,
      ));
      const tube = new THREE.Mesh(
        trackGeometry(new THREE.TubeGeometry(curve, segments, radius, 7, false)),
        ballMaterial(color),
      );
      tag(tube);
      parent.add(tube);
      pickables.push(tube);
      const grab = new THREE.Mesh(
        trackGeometry(new THREE.TubeGeometry(curve, segments, 0.28, 6, false)),
        trackMaterial(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })),
      );
      tag(grab);
      parent.add(grab);
      pickables.push(grab);
      parent.add(new THREE.Mesh(trackGeometry(ribbonGeometry(ground, 0.04, true)), dashMaterial(color)));
    }
  }

  if (!ball.showMarker) return pickables;

  const shape = markerShape(ball.hitType);
  const radius = markerWorldRadius(ball.hitHardness);
  const markerGeometry = shape === 'square'
    ? new THREE.BoxGeometry(radius * 1.75, radius * 0.85, radius * 1.75)
    : shape === 'diamond'
      ? new THREE.OctahedronGeometry(radius * 1.05, 0)
      : new THREE.SphereGeometry(radius, 18, 14);
  const marker = new THREE.Mesh(trackGeometry(markerGeometry), ballMaterial(color));
  const markerLift = shape === 'square' ? radius * 0.45 : radius;
  marker.position.set(landing.x, BALLPARK_SURFACE + 0.045 + markerLift, landing.z);
  if (shape === 'diamond') marker.rotation.y = Math.PI / 4;
  tag(marker);
  parent.add(marker);
  pickables.push(marker);
  include?.(marker.position);

  const ring = new THREE.Mesh(
    trackGeometry(new THREE.RingGeometry(radius * 0.15, radius * 1.45, 20)),
    trackMaterial(new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.28, side: THREE.DoubleSide })),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(landing.x, BALLPARK_SURFACE + 0.03, landing.z);
  parent.add(ring);
  return pickables;
}
