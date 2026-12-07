'use client';

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { RotateCcw } from 'lucide-react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { addBattedBall } from '@/components/stats/batted-ball-3d';
import { addBallpark, addBallparkLights, BALLPARK_SURFACE, batterBoxPoint, liftPoint } from '@/components/stats/ballpark-3d';
import { fieldToWorld, type WorldPoint } from '@/components/stats/spray-chart-geometry';
import { useI18n } from '@/lib/i18n/locale-context';
import type { ReplayFrame } from './game-replay-clock';
import { sampleThrow } from './game-replay-fielding';
import { runnerPace, samplePath, standingPoint, type ReplayBeat, type RunnerCue } from './game-replay';

interface GameReplay3DProps {
  frame: RefObject<ReplayFrame>;
  invalidateRef: RefObject<(() => void) | null>;
  caption: string;
  prominent: boolean;
  scorebug: ReactNode;
}

interface RunnerView {
  group: THREE.Group;
  body: THREE.MeshLambertMaterial;
  head: THREE.MeshLambertMaterial;
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  label: string;
}

const RUNNER_POOL = 6;
const FIELDER_POOL = 18;

export function GameReplay3D({ frame, invalidateRef, caption, prominent, scorebug }: GameReplay3DProps) {
  const { messages: { game, replay } } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const resetRef = useRef<(() => void) | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch {
      setUnavailable(true);
      return;
    }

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
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0xeef3f8, 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Let normal wheel gestures scroll the game page. A focused canvas or Ctrl+wheel still zooms.
    const letPageScroll = (event: WheelEvent) => {
      if (!event.ctrlKey && document.activeElement !== canvas) event.stopImmediatePropagation();
    };
    canvas.addEventListener('wheel', letPageScroll, { capture: true });

    addBallparkLights(scene);
    addBallpark(scene, trackGeometry, trackMaterial);

    const ballMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf7f4ee }));
    const ball = new THREE.Mesh(trackGeometry(new THREE.SphereGeometry(0.16, 20, 16)), ballMaterial);
    ball.visible = false;
    scene.add(ball);

    const trailPositions = new Float32Array(80 * 3);
    const trailGeometry = trackGeometry(new THREE.BufferGeometry());
    trailGeometry.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
    trailGeometry.setDrawRange(0, 0);
    const trailMaterial = trackMaterial(new THREE.LineBasicMaterial({ color: 0xf7f4ee, transparent: true, depthWrite: false }));
    const trail = new THREE.Line(trailGeometry, trailMaterial);
    trail.frustumCulled = false;
    trail.visible = false;
    scene.add(trail);

    const shadowMaterial = trackMaterial(new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.28 }));
    const shadow = new THREE.Mesh(trackGeometry(new THREE.CircleGeometry(0.16, 18)), shadowMaterial);
    shadow.rotation.x = -Math.PI / 2;
    shadow.visible = false;
    scene.add(shadow);

    const hitBin: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] } = { geometries: [], materials: [] };
    let hitGroup: THREE.Group | null = null;
    let hitMarker: THREE.Group | null = null;
    let hitKey = '';
    const dropHit = () => {
      if (hitGroup) {
        scene.remove(hitGroup);
        hitGroup = null;
      }
      hitMarker = null;
      for (const geometry of hitBin.geometries) geometry.dispose();
      for (const material of hitBin.materials) material.dispose();
      hitBin.geometries = [];
      hitBin.materials = [];
      hitKey = '';
    };
    const trackHitGeometry = (geometry: THREE.BufferGeometry) => {
      hitBin.geometries.push(geometry);
      return geometry;
    };
    const trackHitMaterial = <T extends THREE.Material>(material: T) => {
      hitBin.materials.push(material);
      return material;
    };
    const showHit = (beat: ReplayBeat) => {
      const ball = beat.ball;
      if (ball.type !== 'path') {
        dropHit();
        return;
      }
      const landing = ball.landing ?? ball.points[ball.points.length - 1] ?? null;
      const key = [beat.eventId, ball.kind, ball.color, ball.hitType ?? '', ball.hitHardness ?? '', ball.marker ? 1 : 0, landing?.x ?? '', landing?.z ?? ''].join('|');
      if (key === hitKey) return;
      dropHit();
      hitKey = key;
      hitGroup = new THREE.Group();
      const ballMaterialFor = (hex: string) => trackHitMaterial(new THREE.MeshBasicMaterial({ color: hex, side: THREE.DoubleSide }));
      const dashMaterialFor = (hex: string) => trackHitMaterial(new THREE.MeshBasicMaterial({
        color: hex,
        transparent: true,
        opacity: 0.4,
        side: THREE.DoubleSide,
      }));
      const outlineMaterial = trackHitMaterial(new THREE.MeshBasicMaterial({ color: 0x1e293b, side: THREE.BackSide }));
      const style = {
        landing: landing ?? { x: 0, y: 0, z: 0 },
        color: ball.color,
        hitType: ball.hitType,
        hitHardness: ball.hitHardness,
      };
      if (ball.kind !== 'none') {
        addBattedBall(hitGroup,
          { ...style, trajectory: { kind: ball.kind, points: ball.points, ground: ball.ground }, showMarker: false },
          trackHitGeometry, ballMaterialFor, dashMaterialFor, outlineMaterial, trackHitMaterial);
      }
      if (ball.marker && landing) {
        hitMarker = new THREE.Group();
        hitGroup.add(hitMarker);
        addBattedBall(hitMarker, { ...style, trajectory: null, showMarker: true },
          trackHitGeometry, ballMaterialFor, dashMaterialFor, outlineMaterial, trackHitMaterial);
      }
      scene.add(hitGroup);
    };

    const runners: RunnerView[] = [];
    for (let index = 0; index < RUNNER_POOL; index++) {
      const body = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x1e3a5f }));
      const head = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf1d7bd }));
      const torso = new THREE.Mesh(trackGeometry(new THREE.CylinderGeometry(0.09, 0.11, 0.28, 10)), body);
      torso.position.y = 0.22;
      const skull = new THREE.Mesh(trackGeometry(new THREE.SphereGeometry(0.11, 14, 12)), head);
      skull.position.y = 0.46;
      const material = trackMaterial(new THREE.SpriteMaterial({ transparent: true, depthTest: false }));
      const sprite = new THREE.Sprite(material);
      sprite.position.y = 0.84;
      sprite.scale.set(1.8, 0.46, 1);
      sprite.visible = false;
      const group = new THREE.Group();
      group.add(torso, skull, sprite);
      group.visible = false;
      scene.add(group);
      runners.push({ group, body, head, sprite, material, label: '' });
    }

    const fielders: RunnerView[] = [];
    for (let index = 0; index < FIELDER_POOL; index++) {
      const body = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xe8eef5 }));
      const head = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf1d7bd }));
      const torso = new THREE.Mesh(trackGeometry(new THREE.CylinderGeometry(0.075, 0.09, 0.24, 10)), body);
      torso.position.y = 0.18;
      const skull = new THREE.Mesh(trackGeometry(new THREE.SphereGeometry(0.09, 14, 12)), head);
      skull.position.y = 0.38;
      const material = trackMaterial(new THREE.SpriteMaterial({ transparent: true, depthTest: false }));
      const sprite = new THREE.Sprite(material);
      sprite.position.y = 0.72;
      sprite.scale.set(1.42, 0.36, 1);
      sprite.renderOrder = 2;
      sprite.visible = false;
      const group = new THREE.Group();
      group.add(torso, skull, sprite);
      group.visible = false;
      scene.add(group);
      fielders.push({ group, body, head, sprite, material, label: '' });
    }

    const bounds = new THREE.Box3();
    for (const corner of [fieldToWorld(46, 77), fieldToWorld(254, 77), fieldToWorld(150, -18), fieldToWorld(150, 188)]) {
      bounds.expandByPoint(liftPoint(corner));
    }
    bounds.expandByPoint(liftPoint(fieldToWorld(150, 30), 4.4));
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z, 8);
    const viewTarget = new THREE.Vector3(center.x * 0.08, BALLPARK_SURFACE + Math.min(2.6, size.y * 0.34), center.z * 0.62);
    const viewOffset = new THREE.Vector3(0.98, 0.7, -0.68).normalize().multiplyScalar(span * 1.32);
    camera.position.copy(viewTarget).add(viewOffset);
    camera.lookAt(viewTarget);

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

    const place = (object: THREE.Object3D, point: WorldPoint, lift = 0) => {
      object.position.set(point.x, point.y + BALLPARK_SURFACE + lift, point.z);
    };

    const setLabel = (view: RunnerView, name: string) => {
      const shown = name.trim();
      if (!shown) {
        view.sprite.visible = false;
        return;
      }
      if (view.label !== shown) {
        view.label = shown;
        view.material.map?.dispose();
        view.material.map = labelTexture(shown);
        view.material.needsUpdate = true;
      }
      view.sprite.visible = true;
    };

    const setOpacity = (view: RunnerView, opacity: number) => {
      const shown = Math.max(0, Math.min(1, opacity));
      for (const material of [view.body, view.head]) {
        material.opacity = shown;
        material.transparent = shown < 0.99;
      }
      view.material.opacity = shown;
      view.group.visible = shown > 0.04;
    };

    const paint = (beat: ReplayBeat, progress: number, hold: number) => {
      const moving = new Set(beat.runners.map((runner) => runner.id));
      const drawn: { id: number; name: string; point: WorldPoint; opacity: number }[] = [];
      const elapsed = progress < 1
        ? progress * beat.motion
        : beat.motion + hold * Math.max(0, beat.duration - beat.motion);
      const travelOf = (runner: RunnerCue) => (runner.seconds > 0 ? runner.seconds : Math.max(beat.motion, 0.001));
      const alongOf = (runner: RunnerCue) => runnerPace(Math.min(1, elapsed / travelOf(runner)));
      const scoreOpacity = (runner: RunnerCue) => {
        const fadeAt = travelOf(runner) + 0.12;
        if (elapsed <= fadeAt) return 1;
        return Math.max(0, 1 - (elapsed - fadeAt) / 0.4);
      };
      if (progress >= 1) {
        for (const bag of ['first', 'second', 'third'] as const) {
          const occupant = beat.basesAfter[bag];
          if (!occupant) continue;
          drawn.push({ id: occupant.id, name: occupant.name, point: standingPoint(bag), opacity: 1 });
        }
        for (const runner of beat.runners) {
          if (runner.action === 'out') {
            const point = runner.points[runner.points.length - 1];
            if (!point) continue;
            drawn.push({ id: runner.id, name: runner.name, point, opacity: 1 - hold });
            continue;
          }
          if (runner.action !== 'score') continue;
          const point = runner.points[runner.points.length - 1];
          if (!point) continue;
          const opacity = scoreOpacity(runner);
          if (opacity <= 0.04) continue;
          drawn.push({ id: runner.id, name: runner.name, point, opacity });
        }
      } else {
        for (const runner of beat.runners) {
          if (runner.action === 'fade') {
            drawn.push({ id: runner.id, name: runner.name, point: runner.points[0] ?? standingPoint('first'), opacity: 1 - progress });
          } else if (runner.action === 'place') {
            drawn.push({ id: runner.id, name: runner.name, point: runner.points[0] ?? standingPoint('first'), opacity: Math.max(0.15, progress) });
          } else if (runner.action === 'out') {
            drawn.push({ id: runner.id, name: runner.name, point: samplePath(runner.points, alongOf(runner)), opacity: 1 });
          } else if (runner.action === 'score') {
            const opacity = scoreOpacity(runner);
            if (opacity <= 0.04) continue;
            drawn.push({ id: runner.id, name: runner.name, point: samplePath(runner.points, alongOf(runner)), opacity });
          } else {
            drawn.push({ id: runner.id, name: runner.name, point: samplePath(runner.points, alongOf(runner)), opacity: 1 });
          }
        }
        for (const bag of ['first', 'second', 'third'] as const) {
          const occupant = beat.basesBefore[bag];
          if (!occupant || moving.has(occupant.id)) continue;
          drawn.push({ id: occupant.id, name: occupant.name, point: standingPoint(bag), opacity: 1 });
        }
      }
      const batter = beat.batter;
      const alreadyRunning = batter != null && beat.runners.some((runner) => runner.id === batter.id);
      if (batter && !alreadyRunning && !drawn.some((person) => person.id === batter.id)) {
        const spot = batterBoxPoint(batter.bats);
        const opacity = !beat.batterStays && progress >= 1 ? 1 - hold : 1;
        if (opacity > 0.04) {
          drawn.push({ id: batter.id, name: batter.name, point: fieldToWorld(spot.x, spot.y, 0), opacity });
        }
      }

      runners.forEach((view, index) => {
        const runner = drawn[index];
        if (!runner) {
          view.group.visible = false;
          return;
        }
        place(view.group, runner.point);
        setOpacity(view, runner.opacity);
        setLabel(view, runner.name);
      });

      const movingFielders = new Set(beat.fielderMoves.map((move) => move.playerId));
      const drawnFielders: { name: string; point: WorldPoint; opacity: number; result: 'out' | 'error' | null }[] = [];
      for (const move of beat.fielderMoves) {
        const t = ease(progressWindow(progress, move.start, move.end));
        const point = move.action === 'move' ? samplePath(move.points, t) : (move.points[0] ?? { x: 0, y: 0, z: 0 });
        const opacity = move.action === 'fade' ? 1 - t : move.action === 'enter' ? Math.max(0.08, t) : 1;
        drawnFielders.push({
          name: move.name,
          point,
          opacity,
          result: move.result && t >= 0.98 ? move.result : null,
        });
      }
      for (const fielder of beat.fielders) {
        if (movingFielders.has(fielder.playerId)) continue;
        drawnFielders.push({ name: fielder.name, point: fielder.home, opacity: 1, result: null });
      }
      fielders.forEach((view, index) => {
        const fielder = drawnFielders[index];
        if (!fielder) {
          view.group.visible = false;
          return;
        }
        place(view.group, fielder.point);
        setOpacity(view, fielder.opacity);
        setLabel(view, fielder.name);
        const jersey = fielder.result === 'error' ? 0x60a5fa : fielder.result === 'out' ? 0xffffff : 0xe8eef5;
        view.body.color.setHex(jersey);
        view.group.scale.setScalar(fielder.result ? 1.08 : 1);
      });

      showHit(beat);
      const throws = beat.throws;
      const arrival = beat.ballArrival ?? 1;
      if (hitMarker) hitMarker.visible = beat.ball.type === 'path' && (beat.ball.kind === 'none' || progress >= arrival);
      const throwing = throws.length > 0 && progress + 0.0001 >= (throws[0]?.start ?? 1);
      if (beat.ball.type === 'hidden' && !throwing) {
        ball.visible = false;
        trail.visible = false;
        shadow.visible = false;
        return;
      }

      let spot: WorldPoint;
      if (throwing) {
        const current = throws.find((item) => progress <= item.end + 0.0001) ?? throws[throws.length - 1]!;
        const t = progress >= current.end ? 1 : progressWindow(progress, current.start, current.end);
        spot = sampleThrow(current.from, current.to, t);
      } else if (beat.ball.type === 'path' || beat.ball.type === 'pitch') {
        const points = beat.ball.type === 'path' && beat.ball.kind === 'ground' ? beat.ball.ground : beat.ball.points;
        const along = beat.ball.type === 'path'
          ? (arrival > 0 ? Math.min(1, progress / arrival) : 1)
          : (throws.length > 0 && arrival > 0 ? Math.min(1, progress / arrival) : progress);
        spot = samplePath(points, along);
      } else {
        ball.visible = false;
        trail.visible = false;
        shadow.visible = false;
        return;
      }
      place(ball, spot, 0.16);
      ball.visible = true;
      ballMaterial.color.set('#f7f4ee');

      if (beat.ball.type === 'pitch') {
        const points = beat.ball.points;
        const tail = Math.max(0, progress - 0.26);
        const count = 10;
        for (let index = 0; index < count; index++) {
          const point = samplePath(points, tail + (progress - tail) * index / (count - 1));
          trailPositions[index * 3] = point.x;
          trailPositions[index * 3 + 1] = point.y + BALLPARK_SURFACE + 0.08;
          trailPositions[index * 3 + 2] = point.z;
        }
        trailGeometry.setDrawRange(0, count);
        trailGeometry.attributes.position!.needsUpdate = true;
        trailMaterial.opacity = 0.9 * (1 - hold);
        trail.visible = progress > 0.02 && hold < 1;
      } else {
        trail.visible = false;
      }

      shadow.visible = true;
      shadow.position.set(spot.x, BALLPARK_SURFACE + 0.035, spot.z);
      const height = Math.max(0, spot.y);
      const scale = 0.7 + Math.min(1.4, height * 0.35);
      shadow.scale.setScalar(scale);
      shadowMaterial.opacity = Math.max(0.08, 0.3 - height * 0.04);
    };

    let requestedFrame: number | null = null;
    let lost = false;
    let lastBeat: ReplayBeat | null | undefined;
    let lastElapsed = -1;
    const invalidate = () => {
      if (!lost && requestedFrame == null) requestedFrame = requestAnimationFrame(draw);
    };

    function draw() {
      requestedFrame = null;
      const { beat, elapsed } = frame.current;
      const shownTime = beat ? Math.min(elapsed, beat.duration) : 0;
      if (lastBeat !== beat || lastElapsed !== shownTime) {
        lastBeat = beat;
        lastElapsed = shownTime;
        if (beat) {
          const progress = beat.motion <= 0 ? 1 : Math.min(1, shownTime / beat.motion);
          const hold = progress < 1 ? 0 : progressWindow(shownTime, beat.motion, beat.duration);
          paint(beat, progress, hold);
        } else {
          ball.visible = trail.visible = shadow.visible = false;
          dropHit();
          for (const view of [...runners, ...fielders]) view.group.visible = false;
        }
      }
      // Damping schedules more frames through the controls' change event, then goes idle.
      controls.update();
      renderer.render(scene, camera);
    }

    const resize = () => {
      const nextWidth = el.clientWidth;
      const nextHeight = el.clientHeight;
      if (nextWidth < 2 || nextHeight < 2) return;
      camera.aspect = nextWidth / nextHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(nextWidth, nextHeight, false);
      invalidate();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();

    const contextLost = (event: Event) => {
      event.preventDefault();
      lost = true;
      if (requestedFrame != null) cancelAnimationFrame(requestedFrame);
      requestedFrame = null;
      setUnavailable(true);
    };
    const contextRestored = () => {
      lost = false;
      setUnavailable(false);
      invalidate();
    };
    canvas.addEventListener('webglcontextlost', contextLost);
    canvas.addEventListener('webglcontextrestored', contextRestored);
    controls.addEventListener('change', invalidate);
    invalidateRef.current = () => {
      const { beat, elapsed } = frame.current;
      if (lastBeat !== beat || lastElapsed !== (beat ? Math.min(elapsed, beat.duration) : 0)) invalidate();
    };
    invalidate();

    return () => {
      if (requestedFrame != null) cancelAnimationFrame(requestedFrame);
      observer.disconnect();
      canvas.removeEventListener('wheel', letPageScroll, true);
      canvas.removeEventListener('webglcontextlost', contextLost);
      canvas.removeEventListener('webglcontextrestored', contextRestored);
      controls.removeEventListener('change', invalidate);
      controls.dispose();
      dropHit();
      for (const view of [...runners, ...fielders]) view.material.map?.dispose();
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      renderer.dispose();
      resetRef.current = null;
      invalidateRef.current = null;
    };
  }, [frame, invalidateRef]);

  return (
    <div className="relative w-full bg-[#eef3f8]">
      <div className="relative flex items-center justify-between gap-2 bg-[#17212f] p-2 sm:absolute sm:inset-x-3 sm:top-3 sm:z-10 sm:items-start sm:bg-transparent sm:p-0 sm:pointer-events-none">
        <div className="min-w-0 flex-1">{scorebug}</div>
        {!unavailable && <button type="button" onClick={() => resetRef.current?.()} aria-label={replay.resetView} title={replay.resetView}
          className="pointer-events-auto inline-flex size-10 shrink-0 items-center justify-center rounded-lg border border-white/25 bg-[#101721] text-white shadow-sm hover:bg-[#243347] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#ffd166]">
          <RotateCcw className="size-4" aria-hidden="true" />
        </button>}
      </div>
      <div className="relative">
        <div
          ref={containerRef}
          className="relative w-full overflow-hidden"
          style={{ aspectRatio: '720 / 480' }}
        >
          <canvas ref={canvasRef} role="img" aria-label={replay.fieldAria}
            aria-hidden={unavailable || undefined} tabIndex={unavailable ? -1 : 0}
            className={`block size-full cursor-grab touch-none active:cursor-grabbing focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-sky-600 ${unavailable ? 'invisible' : ''}`} />
          {unavailable && <p role="status" className="absolute inset-x-4 top-1/2 -translate-y-1/2 text-center text-sm text-slate-700">{replay.fieldUnavailable}</p>}
        </div>
        {caption && (
          <div className={`pointer-events-none absolute z-10 w-max max-w-[92%] overflow-hidden rounded-md border border-white/25 bg-[#101721]/95 text-xs font-semibold text-white shadow-md ${
            prominent && !unavailable ? 'left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2' : 'bottom-3 left-1/2 -translate-x-1/2'
          }`}>
            <div className="flex items-center gap-2 border-l-2 border-[#ffd166] px-3 py-2">
              <span className="text-[9px] font-bold uppercase tracking-wider text-[#ffd166]">{game.replay}</span>
              <span className="min-w-0 break-words">{caption}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ease(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

function progressWindow(progress: number, start: number, end: number): number {
  if (end <= start) return progress >= end ? 1 : 0;
  return Math.max(0, Math.min(1, (progress - start) / (end - start)));
}

function labelTexture(text: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const context = canvas.getContext('2d');
  if (!context) return new THREE.CanvasTexture(canvas);
  context.clearRect(0, 0, 256, 64);
  context.fillStyle = 'rgba(255,255,255,0.94)';
  context.beginPath();
  context.roundRect(8, 8, 240, 48, 16);
  context.fill();
  context.fillStyle = '#0f172a';
  context.font = '600 26px sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const shown = text.length > 16 ? `${text.slice(0, 15)}…` : text;
  context.fillText(shown, 128, 33);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
