'use client';

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { addBattedBall } from '@/components/stats/batted-ball-3d';
import { addBallpark, addBallparkLights, BALLPARK_SURFACE, batterBoxPoint, liftPoint } from '@/components/stats/ballpark-3d';
import { fieldToWorld, type WorldPoint } from '@/components/stats/spray-chart-geometry';
import { sampleThrow } from './game-replay-fielding';
import { runnerPace, samplePath, standingPoint, type ReplayBeat, type ReplayPlay, type RunnerCue } from './game-replay';

interface GameReplay3DProps {
  play: ReplayPlay | null;
  playing: boolean;
  startBeat: number;
  seekToken: number;
  caption: string;
  prominent: boolean;
  onBeatIndex: (index: number) => void;
  onComplete: () => void;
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

export function GameReplay3D({
  play,
  playing,
  startBeat,
  seekToken,
  caption,
  prominent,
  onBeatIndex,
  onComplete,
}: GameReplay3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const resetRef = useRef<(() => void) | null>(null);
  const playRef = useRef(play);
  const playingRef = useRef(playing);
  const startBeatRef = useRef(startBeat);
  const seekRef = useRef(seekToken);
  const onBeatRef = useRef(onBeatIndex);
  const onCompleteRef = useRef(onComplete);
  playRef.current = play;
  playingRef.current = playing;
  startBeatRef.current = startBeat;
  seekRef.current = seekToken;
  onBeatRef.current = onBeatIndex;
  onCompleteRef.current = onComplete;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const textures: THREE.Texture[] = [];
    const trackGeometry = (geometry: THREE.BufferGeometry) => {
      geometries.push(geometry);
      return geometry;
    };
    const trackMaterial = <T extends THREE.Material>(material: T) => {
      materials.push(material);
      return material;
    };

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xc5d8ea);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.08, 240);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0xc5d8ea, 1);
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
      'Three-dimensional game replay on the baseball field. Drag to rotate. Scroll or pinch to zoom.',
    );
    el.appendChild(renderer.domElement);

    addBallparkLights(scene);
    addBallpark(scene, trackGeometry, trackMaterial, { floor: 0x6d9a62 });

    const ballMaterial = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf7f4ee }));
    const ball = new THREE.Mesh(trackGeometry(new THREE.SphereGeometry(0.16, 20, 16)), ballMaterial);
    ball.visible = false;
    scene.add(ball);

    const trailPositions = new Float32Array(80 * 3);
    const trailGeometry = trackGeometry(new THREE.BufferGeometry());
    trailGeometry.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
    trailGeometry.setDrawRange(0, 0);
    const trailMaterial = trackMaterial(new THREE.LineBasicMaterial({ color: 0xf7f4ee }));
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
    let hitKey = '';
    const dropHit = () => {
      if (hitGroup) {
        scene.remove(hitGroup);
        hitGroup = null;
      }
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
      addBattedBall(
        hitGroup,
        {
          trajectory: ball.kind === 'none' ? null : { kind: ball.kind, points: ball.points, ground: ball.ground },
          landing: landing ?? { x: 0, y: 0, z: 0 },
          color: ball.color,
          hitType: ball.hitType,
          hitHardness: ball.hitHardness,
          showMarker: Boolean(ball.marker && landing),
        },
        trackHitGeometry,
        ballMaterialFor,
        dashMaterialFor,
        outlineMaterial,
        trackHitMaterial,
      );
      scene.add(hitGroup);
    };

    const runners: RunnerView[] = [];
    for (let index = 0; index < RUNNER_POOL; index++) {
      const body = trackMaterial(new THREE.MeshLambertMaterial({ color: 0x1e3a5f }));
      const head = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf1d7bd }));
      const torso = new THREE.Mesh(trackGeometry(new THREE.CylinderGeometry(0.1, 0.13, 0.34, 12)), body);
      torso.position.y = 0.26;
      const skull = new THREE.Mesh(trackGeometry(new THREE.SphereGeometry(0.12, 14, 12)), head);
      skull.position.y = 0.54;
      const material = trackMaterial(new THREE.SpriteMaterial({ transparent: true, depthTest: false }));
      const sprite = new THREE.Sprite(material);
      sprite.position.y = 0.92;
      sprite.scale.set(1.15, 0.3, 1);
      sprite.visible = false;
      const group = new THREE.Group();
      group.add(torso, skull, sprite);
      group.visible = false;
      scene.add(group);
      runners.push({ group, body, head, sprite, material, label: '' });
    }

    const fielders: RunnerView[] = [];
    for (let index = 0; index < FIELDER_POOL; index++) {
      const body = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf7f8fa }));
      const head = trackMaterial(new THREE.MeshLambertMaterial({ color: 0xf1d7bd }));
      const torso = new THREE.Mesh(trackGeometry(new THREE.CylinderGeometry(0.09, 0.11, 0.3, 12)), body);
      torso.position.y = 0.22;
      const skull = new THREE.Mesh(trackGeometry(new THREE.SphereGeometry(0.1, 14, 12)), head);
      skull.position.y = 0.46;
      const material = trackMaterial(new THREE.SpriteMaterial({ transparent: true, depthTest: false }));
      const sprite = new THREE.Sprite(material);
      sprite.position.y = 0.8;
      sprite.scale.set(1.05, 0.28, 1);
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
    const viewOffset = new THREE.Vector3(0.98, 0.62, -0.68).normalize().multiplyScalar(span * 1.12);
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
        const texture = labelTexture(fieldName(shown));
        textures.push(texture);
        if (view.material.map) view.material.map.dispose();
        view.material.map = texture;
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
        trailMaterial.color.set('#f7f4ee');
        const count = Math.max(2, Math.min(points.length, Math.round(progress * (points.length - 1)) + 1));
        for (let index = 0; index < count; index++) {
          const point = index === count - 1 ? spot : points[Math.min(index, points.length - 1)]!;
          trailPositions[index * 3] = point.x;
          trailPositions[index * 3 + 1] = point.y + BALLPARK_SURFACE + 0.08;
          trailPositions[index * 3 + 2] = point.z;
        }
        trailGeometry.setDrawRange(0, count);
        trailGeometry.attributes.position!.needsUpdate = true;
        trail.visible = progress > 0.02;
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

    const anim = { seek: -1, playId: '', beatIndex: 0, beatTime: 0, completed: false };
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
    let last = performance.now();
    const loop = () => {
      frame = requestAnimationFrame(loop);
      const now = performance.now();
      let dt = (now - last) / 1000;
      last = now;
      if (document.hidden) dt = 0;
      else dt = Math.min(dt, 0.05);

      const current = playRef.current;
      if (!current || current.beats.length === 0) {
        ball.visible = false;
        trail.visible = false;
        shadow.visible = false;
        dropHit();
        for (const view of runners) view.group.visible = false;
        for (const view of fielders) view.group.visible = false;
      } else {
        if (anim.seek !== seekRef.current || anim.playId !== current.id) {
          anim.seek = seekRef.current;
          anim.playId = current.id;
          anim.beatIndex = Math.max(0, Math.min(current.beats.length - 1, startBeatRef.current));
          anim.beatTime = 0;
          anim.completed = false;
          onBeatRef.current(anim.beatIndex);
        }
        const beat = current.beats[anim.beatIndex]!;
        if (playingRef.current && !anim.completed) {
          anim.beatTime += dt;
          if (anim.beatTime >= beat.duration) {
            if (anim.beatIndex < current.beats.length - 1) {
              anim.beatIndex += 1;
              anim.beatTime = 0;
              onBeatRef.current(anim.beatIndex);
            } else {
              anim.beatTime = beat.duration;
              if (!anim.completed) {
                anim.completed = true;
                onCompleteRef.current();
              }
            }
          }
        }
        const shown = current.beats[anim.beatIndex]!;
        const progress = shown.motion <= 0 ? 1 : Math.min(1, anim.beatTime / shown.motion);
        const holdSpan = Math.max(0.001, shown.duration - shown.motion);
        const hold = progress < 1 ? 0 : Math.max(0, Math.min(1, (anim.beatTime - shown.motion) / holdSpan));
        paint(shown, progress, hold);
      }

      controls.update();
      renderer.render(scene, camera);
    };
    loop();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      dropHit();
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      for (const texture of textures) texture.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      resetRef.current = null;
    };
  }, []);

  return (
    <div className="relative mx-auto w-full max-w-4xl">
      <div
        ref={containerRef}
        className="relative w-full cursor-grab overflow-hidden rounded-2xl border border-border/70 bg-[#c5d8ea] touch-none active:cursor-grabbing"
        style={{ aspectRatio: '720 / 480' }}
      />
      <button
        type="button"
        onClick={() => resetRef.current?.()}
        className="absolute right-2 top-2 z-10 min-h-8 rounded-full border border-[#ccc] bg-white/95 px-3 py-1 text-[11px] font-medium text-[#333] shadow-sm hover:bg-white"
      >
        Front view
      </button>
      {caption ? (
        <div
          className={`pointer-events-none absolute z-10 max-w-[92%] rounded-full border border-[#ccc] bg-white/95 px-3 py-1.5 text-center text-xs text-[#111] shadow-sm ${
            prominent ? 'left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-sm' : 'top-3 left-1/2 -translate-x-1/2'
          }`}
        >
          {caption}
        </div>
      ) : null}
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

function fieldName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1]! : (parts[0] ?? '');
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
