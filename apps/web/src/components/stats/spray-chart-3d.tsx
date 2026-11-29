'use client';

import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  ballLabel,
  buildTrajectory3D,
  fieldToWorld,
  isPlottable,
  markerShape,
  markerWorldRadius,
  resultColor,
  sprayResult,
  type SprayChartHit,
  type WorldPoint,
} from './spray-chart-geometry';

interface SprayChart3DProps {
  hits: SprayChartHit[];
  width?: number;
  height?: number;
  showLegend?: boolean;
}

/** Playing surface sits on top of a thin grass slab so a side view still reads as a field. */
const SURFACE = 0.16;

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
  samples.forEach((point, index) => {
    const world = fieldToWorld(point.x, point.y);
    if (index === 0) shape.moveTo(world.x, -world.z);
    else shape.lineTo(world.x, -world.z);
  });
  return shape;
}

function lift(point: WorldPoint, extra = 0) {
  return new THREE.Vector3(point.x, point.y + SURFACE + extra, point.z);
}

function ribbonGeometry(points: THREE.Vector3[], width: number, dashed: boolean) {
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
  return samples.map((point) => lift(fieldToWorld(point.x, point.y), extra));
}

function LegendSwatch({ kind }: { kind: 'fly' | 'pop' | 'line' | 'ground' }) {
  const d = kind === 'fly'
    ? 'M1 12 Q 11 0 21 12'
    : kind === 'pop'
      ? 'M2 12 Q 8 0 14 12'
      : kind === 'line'
        ? 'M1 11 Q 11 7 21 11'
        : 'M1 11 H 21';
  return (
    <svg width="22" height="14" viewBox="0 0 22 14" aria-hidden="true" className="shrink-0">
      <path
        d={d}
        fill="none"
        stroke="#64748b"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeDasharray={kind === 'ground' ? '2.2 1.4' : undefined}
      />
    </svg>
  );
}

export function SprayChart3D({ hits, width = 720, height = 480, showLegend = true }: SprayChart3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const resetRef = useRef<(() => void) | null>(null);
  const [hover, setHover] = useState<{ text: string; x: number; y: number } | null>(null);
  const signature = hits
    .map((hit) => [hit.hitLocationX, hit.hitLocationY, hit.hitType ?? '', hit.hitHardness ?? '', hit.eventType, hit.isOut ? 1 : 0].join(':'))
    .join('|');

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const trackGeometry = (geometry: THREE.BufferGeometry) => {
      geometries.push(geometry);
      return geometry;
    };
    const trackMaterial = <T extends THREE.Material>(material: T) => {
      materials.push(material);
      return material;
    };

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xeef3f8);

    const camera = new THREE.PerspectiveCamera(40, 1, 0.08, 240);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0xeef3f8, 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.style.outline = 'none';
    renderer.domElement.tabIndex = 0;
    renderer.domElement.setAttribute('role', 'img');
    renderer.domElement.setAttribute(
      'aria-label',
      'Three-dimensional spray chart. Drag to rotate. Fly balls are high, pop-ups are higher and shorter, line drives are low, and ground balls stay on the field.',
    );
    el.appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight(0xf8fbff, 0xc5d4c0, 0.95));
    scene.add(new THREE.AmbientLight(0xffffff, 0.38));
    const sun = new THREE.DirectionalLight(0xffffff, 0.9);
    sun.position.set(-12, 18, -8);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xfff7ee, 0.32);
    fill.position.set(14, 9, 10);
    scene.add(fill);

    const floorMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xe7eef3 }));
    const floor = new THREE.Mesh(trackGeometry(new THREE.CircleGeometry(46, 48)), floorMaterial);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.02;
    scene.add(floor);

    const grassMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x3fa45f, side: THREE.DoubleSide }));
    const dirtMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xc98545, side: THREE.DoubleSide }));
    const moundMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x46a864, side: THREE.DoubleSide }));
    const chalkMaterial = trackMaterial(new THREE.MeshBasicMaterial({ color: 0xf8fafc, side: THREE.DoubleSide }));
    const stripeMaterial = trackMaterial(new THREE.MeshBasicMaterial({ color: 0x2f8a50, transparent: true, opacity: 0.45, side: THREE.DoubleSide }));
    const fenceMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xb7c4d0, side: THREE.DoubleSide }));
    const outlineMaterial = trackMaterial(new THREE.MeshBasicMaterial({ color: 0x1e293b, side: THREE.BackSide }));
    const plateMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf8fafc }));

    const fence = sampleQuad({ x: 46, y: 77 }, { x: 150, y: -18 }, { x: 254, y: 77 }, 56);
    const grass = [...fence, { x: 150, y: 183 }];
    const grassGeometry = trackGeometry(new THREE.ExtrudeGeometry(shapeFromField(grass), { depth: SURFACE, bevelEnabled: false }));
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
    dirtGeometry.translate(0, SURFACE + 0.012, 0);
    scene.add(new THREE.Mesh(dirtGeometry, dirtMaterial));

    const moundGeometry = trackGeometry(new THREE.ShapeGeometry(shapeFromField(circleSamples(150, 130, 10))));
    moundGeometry.rotateX(-Math.PI / 2);
    moundGeometry.translate(0, SURFACE + 0.02, 0);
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

    const stripes = [
      [{ x: 64, y: 86 }, { x: 150, y: 6 }, { x: 236, y: 86 }],
      [{ x: 82, y: 96 }, { x: 150, y: 30 }, { x: 218, y: 96 }],
      [{ x: 102, y: 108 }, { x: 150, y: 54 }, { x: 198, y: 108 }],
    ] as const;
    for (const [a, b, c] of stripes) {
      addRibbon(fieldLine(sampleQuad(a, b, c, 24), 0.02), 0.07, stripeMaterial);
    }

    const fencePoints = fence.map((point) => lift(fieldToWorld(point.x, point.y), 0.02));
    const fenceMesh = new THREE.Mesh(trackGeometry(wallGeometry(fencePoints, 0.7)), fenceMaterial);
    scene.add(fenceMesh);

    const baseMaterial = plateMaterial;
    for (const spot of [{ x: 150, y: 78 }, { x: 202, y: 130 }, { x: 98, y: 130 }]) {
      const base = new THREE.Mesh(trackGeometry(new THREE.BoxGeometry(0.36, 0.045, 0.36)), baseMaterial);
      const world = fieldToWorld(spot.x, spot.y);
      base.position.set(world.x, SURFACE + 0.05, world.z);
      base.rotation.y = Math.PI / 4;
      scene.add(base);
    }

    const plateGeometry = trackGeometry(new THREE.ShapeGeometry(shapeFromField([
      { x: 150, y: 180 },
      { x: 147, y: 184 },
      { x: 150, y: 188 },
      { x: 153, y: 184 },
    ])));
    plateGeometry.rotateX(-Math.PI / 2);
    plateGeometry.translate(0, SURFACE + 0.04, 0);
    scene.add(new THREE.Mesh(plateGeometry, plateMaterial));

    const rubber = new THREE.Mesh(trackGeometry(new THREE.BoxGeometry(0.46, 0.03, 0.14)), plateMaterial);
    const rubberSpot = fieldToWorld(150, 129);
    rubber.position.set(rubberSpot.x, SURFACE + 0.05, rubberSpot.z);
    scene.add(rubber);

    const ballMaterials = new Map<string, THREE.MeshBasicMaterial>();
    const dashMaterials = new Map<string, THREE.MeshBasicMaterial>();
    const ballMaterial = (hex: string) => {
      let material = ballMaterials.get(hex);
      if (!material) {
        const color = new THREE.Color(hex);
        material = trackMaterial(new THREE.MeshBasicMaterial({
          color,
          side: THREE.DoubleSide,
        }));
        ballMaterials.set(hex, material);
      }
      return material;
    };
    const dashMaterial = (hex: string) => {
      let material = dashMaterials.get(hex);
      if (!material) {
        material = trackMaterial(new THREE.MeshBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.4,
          side: THREE.DoubleSide,
        }));
        dashMaterials.set(hex, material);
      }
      return material;
    };

    const pickables: THREE.Object3D[] = [];
    const bounds = new THREE.Box3();
    const include = (point: THREE.Vector3) => bounds.expandByPoint(point);

    for (const corner of [fieldToWorld(46, 77), fieldToWorld(254, 77), fieldToWorld(150, -18), fieldToWorld(150, 188)]) {
      include(lift(corner));
    }

    for (const hit of hits) {
      if (!isPlottable(hit)) continue;
      const color = resultColor(sprayResult(hit.eventType));
      const label = ballLabel(hit);
      const landing = fieldToWorld(hit.hitLocationX, hit.hitLocationY, 0);
      include(lift(landing, 0.2));

      const trajectory = buildTrajectory3D(hit);
      if (trajectory) {
        const air = trajectory.points.map((point) => {
          const placed = lift(point, 0.03);
          include(placed);
          return placed;
        });
        const ground = trajectory.ground.map((point) => lift(point, 0.04));
        if (trajectory.kind === 'ground') {
          const mesh = new THREE.Mesh(trackGeometry(ribbonGeometry(ground, 0.055, true)), ballMaterial(color));
          mesh.userData.label = label;
          scene.add(mesh);
          pickables.push(mesh);
        } else {
          const radius = trajectory.kind === 'line' ? 0.05 : trajectory.kind === 'pop' ? 0.068 : 0.078;
          const curve = new PolylineCurve(air);
          const segments = Math.max(12, air.length);
          scene.add(new THREE.Mesh(
            trackGeometry(new THREE.TubeGeometry(curve, segments, radius + 0.02, 7, false)),
            outlineMaterial,
          ));
          const tube = new THREE.Mesh(
            trackGeometry(new THREE.TubeGeometry(curve, segments, radius, 7, false)),
            ballMaterial(color),
          );
          tube.userData.label = label;
          scene.add(tube);
          pickables.push(tube);
          scene.add(new THREE.Mesh(trackGeometry(ribbonGeometry(ground, 0.04, true)), dashMaterial(color)));
        }
      }

      const shape = markerShape(hit.hitType);
      const radius = markerWorldRadius(hit.hitHardness);
      const markerGeometry = shape === 'square'
        ? new THREE.BoxGeometry(radius * 1.75, radius * 0.85, radius * 1.75)
        : shape === 'diamond'
          ? new THREE.OctahedronGeometry(radius * 1.05, 0)
          : new THREE.SphereGeometry(radius, 18, 14);
      const marker = new THREE.Mesh(trackGeometry(markerGeometry), ballMaterial(color));
      const markerLift = shape === 'square' ? radius * 0.45 : radius;
      marker.position.set(landing.x, SURFACE + 0.045 + markerLift, landing.z);
      if (shape === 'diamond') marker.rotation.y = Math.PI / 4;
      marker.userData.label = label;
      scene.add(marker);
      pickables.push(marker);
      include(marker.position);

      const ring = new THREE.Mesh(
        trackGeometry(new THREE.RingGeometry(radius * 0.15, radius * 1.45, 20)),
        trackMaterial(new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.28, side: THREE.DoubleSide })),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(landing.x, SURFACE + 0.03, landing.z);
      scene.add(ring);
    }

    if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-8, 0, 0), new THREE.Vector3(8, 2, 16));
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z, 8);
    const viewTarget = new THREE.Vector3(center.x * 0.08, SURFACE + Math.min(2.6, size.y * 0.34), center.z * 0.62);
    const viewOffset = new THREE.Vector3(0.98, 0.7, -0.68).normalize().multiplyScalar(span * 1.32);
    camera.position.copy(viewTarget).add(viewOffset);
    camera.lookAt(viewTarget);
    camera.updateProjectionMatrix();

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(viewTarget);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.zoomToCursor = true;
    controls.zoomSpeed = 0.7;
    controls.rotateSpeed = 0.78;
    controls.minDistance = Math.max(4, span * 0.35);
    controls.maxDistance = span * 3.4;
    controls.minPolarAngle = 0.16;
    controls.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    controls.listenToKeyEvents(renderer.domElement);
    controls.update();

    const homePosition = camera.position.clone();
    const homeTarget = viewTarget.clone();
    resetRef.current = () => {
      camera.position.copy(homePosition);
      controls.target.copy(homeTarget);
      controls.update();
    };

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const onMove = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const found = raycaster.intersectObjects(pickables, false);
      const text = found[0]?.object.userData.label as string | undefined;
      if (!text) {
        setHover(null);
        return;
      }
      setHover({
        text,
        x: event.clientX - el.getBoundingClientRect().left + 12,
        y: event.clientY - el.getBoundingClientRect().top + 14,
      });
    };
    const onLeave = () => setHover(null);
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerleave', onLeave);

    const resize = () => {
      const nextWidth = el.clientWidth;
      const nextHeight = el.clientHeight;
      if (nextWidth < 2 || nextHeight < 2) return;
      camera.aspect = nextWidth / nextHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(nextWidth, nextHeight, false);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();

    let frame = 0;
    const loop = () => {
      frame = requestAnimationFrame(loop);
      if (document.hidden) return;
      controls.update();
      renderer.render(scene, camera);
    };
    loop();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerleave', onLeave);
      controls.dispose();
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      resetRef.current = null;
      setHover(null);
    };
    // The signature is the hit contents. A new array with the same balls must not rebuild the scene mid-drag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const hitsCount = hits.filter((hit) => sprayResult(hit.eventType) === 'hit').length;
  const outsCount = hits.filter((hit) => sprayResult(hit.eventType) === 'out').length;
  const errorsCount = hits.filter((hit) => sprayResult(hit.eventType) === 'error').length;

  return (
    <div>
      <div className="relative mx-auto w-full max-w-4xl">
        <div
          ref={containerRef}
          className="relative w-full cursor-grab overflow-hidden rounded-2xl border border-border/70 bg-[#eef3f8] touch-none active:cursor-grabbing"
          style={{ aspectRatio: `${width} / ${height}` }}
        />
        <button
          type="button"
          onClick={() => resetRef.current?.()}
          className="absolute right-2 top-2 z-10 min-h-8 rounded-full border border-[#ccc] bg-white/95 px-3 py-1 text-[11px] font-medium text-[#333] shadow-sm hover:bg-white"
        >
          Front view
        </button>
        {hover ? (
          <div
            className="pointer-events-none absolute z-10 rounded border border-[#ccc] bg-white/95 px-2 py-1 text-[10px] text-[#111] shadow-sm"
            style={{ left: hover.x, top: hover.y }}
          >
            {hover.text}
          </div>
        ) : null}
      </div>
      {showLegend ? (
        <div className="mt-3 space-y-1">
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[10px] text-text-muted">
            <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-green-500" /> Hit ({hitsCount})</span>
            <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-red-500" /> Out ({outsCount})</span>
            <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-blue-500" /> Error ({errorsCount})</span>
            <span className="flex items-center gap-1"><LegendSwatch kind="fly" /><span className="inline-block h-2 w-2 rounded-full bg-[#888]" /> Fly</span>
            <span className="flex items-center gap-1"><LegendSwatch kind="pop" /><span className="inline-block h-2 w-2 rounded-full bg-[#888]" /> Pop</span>
            <span className="flex items-center gap-1"><LegendSwatch kind="line" /><span className="inline-block h-2 w-2 rotate-45 bg-[#888]" /> Line</span>
            <span className="flex items-center gap-1"><LegendSwatch kind="ground" /><span className="inline-block h-2 w-2 bg-[#888]" /> Ground</span>
          </div>
          <p className="text-center text-[10px] text-text-muted">
            Drag to rotate the field. Scroll or pinch to zoom. Fly balls travel well above the field, pop-ups are higher and shorter, line drives stay low and flat, and ground balls run on the ground.
          </p>
        </div>
      ) : null}
    </div>
  );
}
