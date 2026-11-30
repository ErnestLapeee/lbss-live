import * as THREE from 'three';
import { fieldToWorld, type WorldPoint } from './spray-chart-geometry';

/** Playing surface sits on top of a thin grass slab so a side view still reads as a field. */
export const BALLPARK_SURFACE = 0.16;

/**
 * Landmarks on the same field drawing the spray chart uses.
 * Home plate is the origin of the world conversion in `fieldToWorld`.
 */
export const FIELD_LANDMARKS = {
  home: { x: 150, y: 183 },
  rubber: { x: 150, y: 129 },
  first: { x: 202, y: 130 },
  second: { x: 150, y: 78 },
  third: { x: 98, y: 130 },
} as const;

/**
 * Center of the home-plate mesh. A runner who scores, or who is standing at
 * home, is placed on this same point so the body sits on the plate.
 */
export const HOME_PLATE = { x: 150, y: 184 } as const;

/** The four corners of the plate mesh, around {@link HOME_PLATE}. */
export function homePlateOutline(): { x: number; y: number }[] {
  return [
    { x: HOME_PLATE.x, y: HOME_PLATE.y - 4 },
    { x: HOME_PLATE.x - 3, y: HOME_PLATE.y },
    { x: HOME_PLATE.x, y: HOME_PLATE.y + 4 },
    { x: HOME_PLATE.x + 3, y: HOME_PLATE.y },
  ];
}

/**
 * Where a batter stands beside the plate.
 * Field x grows toward first base. A left-handed batter stands on that side.
 * A right-handed batter stands on the third-base side. Switch-hitters and
 * anyone without a recorded hand use the right-handed box.
 */
export function batterBoxPoint(bats?: string | null): { x: number; y: number } {
  const hand = (bats ?? '').trim().toUpperCase();
  const towardFirst = hand === 'L' ? 1 : -1;
  return { x: HOME_PLATE.x + towardFirst * 8, y: HOME_PLATE.y + 1 };
}

/**
 * Defensive spots on this field drawing.
 * 1–9 are the standard positions. 11–16 are youth extra fielders (EF–EF6),
 * placed in the gaps so they do not stand on a regular fielder.
 * 10 is the designated hitter and has no spot.
 */
export const FIELDER_SPOTS: Record<number, { x: number; y: number }> = {
  1: { x: 150, y: 129 },
  2: { x: 150, y: 194 },
  3: { x: 192, y: 138 },
  4: { x: 174, y: 110 },
  5: { x: 108, y: 138 },
  6: { x: 126, y: 110 },
  7: { x: 108, y: 38 },
  8: { x: 150, y: 14 },
  9: { x: 192, y: 38 },
  11: { x: 150, y: 52 },
  12: { x: 128, y: 28 },
  13: { x: 172, y: 28 },
  14: { x: 84, y: 58 },
  15: { x: 216, y: 58 },
  16: { x: 150, y: 70 },
};

export function liftPoint(point: WorldPoint, extra = 0) {
  return new THREE.Vector3(point.x, point.y + BALLPARK_SURFACE + extra, point.z);
}

export function ribbonGeometry(points: THREE.Vector3[], width: number, dashed: boolean) {
  const positions: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < points.length - 1; i++) {
    if (dashed && Math.floor(i / 3) % 2 === 1) continue;
    const a = points[i]!;
    const b = points[Math.min(i + 1, points.length - 1)]!;
    const dir = b.clone().sub(a);
    dir.y = 0;
    if (dir.lengthSq() < 1e-8) continue;
    dir.normalize();
    const side = new THREE.Vector3().crossVectors(up, dir).multiplyScalar(width / 2);
    const a1 = a.clone().add(side);
    const a2 = a.clone().sub(side);
    const b1 = b.clone().add(side);
    const b2 = b.clone().sub(side);
    positions.push(
      a1.x, a1.y, a1.z, b1.x, b1.y, b1.z, a2.x, a2.y, a2.z,
      a2.x, a2.y, a2.z, b1.x, b1.y, b1.z, b2.x, b2.y, b2.z,
    );
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function sampleQuad(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
  steps: number,
) {
  const points: { x: number; y: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    points.push({
      x: u * u * a.x + 2 * u * t * b.x + t * t * c.x,
      y: u * u * a.y + 2 * u * t * b.y + t * t * c.y,
    });
  }
  return points;
}

function circleSamples(cx: number, cy: number, radius: number, steps = 28) {
  const points: { x: number; y: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    points.push({ x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius });
  }
  return points;
}

function shapeFromField(samples: { x: number; y: number }[]) {
  const shape = new THREE.Shape();
  // fieldToWorld mirrors x, which reverses polygon winding. Walk the points
  // backward so extrusion normals still face up.
  [...samples].reverse().forEach((point, index) => {
    const world = fieldToWorld(point.x, point.y);
    if (index === 0) shape.moveTo(world.x, -world.z);
    else shape.lineTo(world.x, -world.z);
  });
  return shape;
}

function wallGeometry(points: THREE.Vector3[], height: number) {
  const positions: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    positions.push(
      a.x, a.y, a.z, b.x, b.y, b.z, a.x, a.y + height, a.z,
      a.x, a.y + height, a.z, b.x, b.y, b.z, b.x, b.y + height, b.z,
    );
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function fieldLine(samples: { x: number; y: number }[], extra = 0.045) {
  return samples.map((point) => liftPoint(fieldToWorld(point.x, point.y), extra));
}

type TrackGeometry = (geometry: THREE.BufferGeometry) => THREE.BufferGeometry;
type TrackMaterial = <T extends THREE.Material>(material: T) => T;

/** The shared ballpark: grass, dirt, chalk, fence, bases, plate, and rubber. */
export function addBallpark(scene: THREE.Scene, trackGeometry: TrackGeometry, trackMaterial: TrackMaterial) {
  const floorMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xe7eef3 }));
  const floor = new THREE.Mesh(trackGeometry(new THREE.CircleGeometry(46, 48)), floorMaterial);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.02;
  scene.add(floor);

  const grassMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x3fa45f, side: THREE.DoubleSide }));
  const dirtMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xc98545, side: THREE.DoubleSide }));
  const moundMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xd7a15c, side: THREE.DoubleSide }));
  const trackDirtMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xb08968, side: THREE.DoubleSide }));
  const chalkMaterial = trackMaterial(new THREE.MeshBasicMaterial({ color: 0xf8fafc, side: THREE.DoubleSide }));
  const stripeMaterial = trackMaterial(new THREE.MeshBasicMaterial({ color: 0x2f8a50, transparent: true, opacity: 0.45, side: THREE.DoubleSide }));
  const fenceMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xb7c4d0, side: THREE.DoubleSide }));
  const plateMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf8fafc }));

  const fence = sampleQuad({ x: 46, y: 77 }, { x: 150, y: -18 }, { x: 254, y: 77 }, 56);
  const grass = [...fence, { x: 150, y: 183 }];
  const grassGeometry = trackGeometry(new THREE.ExtrudeGeometry(shapeFromField(grass), { depth: BALLPARK_SURFACE, bevelEnabled: false }));
  grassGeometry.rotateX(-Math.PI / 2);
  scene.add(new THREE.Mesh(grassGeometry, grassMaterial));

  const dirt = [
    { x: 150, y: 78 },
    { x: 202, y: 130 },
    { x: 150, y: 182 },
    { x: 98, y: 130 },
  ];
  const dirtGeometry = trackGeometry(new THREE.ShapeGeometry(shapeFromField(dirt)));
  dirtGeometry.rotateX(-Math.PI / 2);
  dirtGeometry.translate(0, BALLPARK_SURFACE + 0.012, 0);
  scene.add(new THREE.Mesh(dirtGeometry, dirtMaterial));

  const catcherBox = [
    { x: 124, y: 172 },
    { x: 176, y: 172 },
    { x: 178, y: 206 },
    { x: 122, y: 206 },
  ];
  const catcherGeometry = trackGeometry(new THREE.ShapeGeometry(shapeFromField(catcherBox)));
  catcherGeometry.rotateX(-Math.PI / 2);
  catcherGeometry.translate(0, BALLPARK_SURFACE + 0.013, 0);
  scene.add(new THREE.Mesh(catcherGeometry, dirtMaterial));

  const moundGeometry = trackGeometry(new THREE.ShapeGeometry(shapeFromField(circleSamples(150, 130, 10))));
  moundGeometry.rotateX(-Math.PI / 2);
  moundGeometry.translate(0, BALLPARK_SURFACE + 0.02, 0);
  scene.add(new THREE.Mesh(moundGeometry, moundMaterial));

  const addRibbon = (points: THREE.Vector3[], ribbonWidth: number, material: THREE.Material, dashed = false) => {
    const geometry = trackGeometry(ribbonGeometry(points, ribbonWidth, dashed));
    if (geometry.getAttribute('position').count === 0) return;
    scene.add(new THREE.Mesh(geometry, material));
  };

  addRibbon(fieldLine([fence[0]!, { x: 150, y: 182 }]), 0.055, chalkMaterial);
  addRibbon(fieldLine([fence[fence.length - 1]!, { x: 150, y: 182 }]), 0.055, chalkMaterial);
  addRibbon(fieldLine([{ x: 150, y: 182 }, { x: 202, y: 130 }]), 0.05, chalkMaterial);
  addRibbon(fieldLine([{ x: 150, y: 182 }, { x: 98, y: 130 }]), 0.05, chalkMaterial);
  addRibbon(fieldLine([{ x: 98, y: 130 }, { x: 150, y: 78 }]), 0.045, chalkMaterial);
  addRibbon(fieldLine([{ x: 202, y: 130 }, { x: 150, y: 78 }]), 0.045, chalkMaterial);

  const warning = sampleQuad({ x: 54, y: 80 }, { x: 150, y: -6 }, { x: 246, y: 80 }, 48);
  addRibbon(fieldLine(warning, 0.025), 0.85, trackDirtMaterial);

  const box = (x0: number, x1: number, y0: number, y1: number) => {
    addRibbon(fieldLine([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }, { x: x0, y: y0 }], 0.05), 0.035, chalkMaterial);
  };
  box(136, 145, 176, 198);
  box(155, 164, 176, 198);

  const stripes = [
    [{ x: 64, y: 86 }, { x: 150, y: 6 }, { x: 236, y: 86 }],
    [{ x: 82, y: 96 }, { x: 150, y: 30 }, { x: 218, y: 96 }],
    [{ x: 102, y: 108 }, { x: 150, y: 54 }, { x: 198, y: 108 }],
  ] as const;
  for (const [a, b, c] of stripes) {
    addRibbon(fieldLine(sampleQuad(a, b, c, 24), 0.02), 0.07, stripeMaterial);
  }

  const fencePoints = fence.map((point) => liftPoint(fieldToWorld(point.x, point.y), 0.02));
  const fenceMesh = new THREE.Mesh(trackGeometry(wallGeometry(fencePoints, 0.7)), fenceMaterial);
  scene.add(fenceMesh);

  for (const spot of [FIELD_LANDMARKS.second, FIELD_LANDMARKS.first, FIELD_LANDMARKS.third]) {
    const base = new THREE.Mesh(trackGeometry(new THREE.BoxGeometry(0.48, 0.05, 0.48)), plateMaterial);
    const world = fieldToWorld(spot.x, spot.y);
    base.position.set(world.x, BALLPARK_SURFACE + 0.05, world.z);
    base.rotation.y = Math.PI / 4;
    scene.add(base);
  }

  const plateGeometry = trackGeometry(new THREE.ShapeGeometry(shapeFromField(homePlateOutline())));
  plateGeometry.rotateX(-Math.PI / 2);
  plateGeometry.translate(0, BALLPARK_SURFACE + 0.04, 0);
  scene.add(new THREE.Mesh(plateGeometry, plateMaterial));

  const rubber = new THREE.Mesh(trackGeometry(new THREE.BoxGeometry(0.46, 0.03, 0.14)), plateMaterial);
  const rubberSpot = fieldToWorld(FIELD_LANDMARKS.rubber.x, FIELD_LANDMARKS.rubber.y);
  rubber.position.set(rubberSpot.x, BALLPARK_SURFACE + 0.05, rubberSpot.z);
  scene.add(rubber);
}

export function addBallparkLights(scene: THREE.Scene) {
  scene.add(new THREE.HemisphereLight(0xf8fbff, 0xc5d4c0, 0.95));
  scene.add(new THREE.AmbientLight(0xffffff, 0.38));
  const sun = new THREE.DirectionalLight(0xffffff, 0.9);
  sun.position.set(-12, 18, -8);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xfff7ee, 0.32);
  fill.position.set(14, 9, 10);
  scene.add(fill);
}
