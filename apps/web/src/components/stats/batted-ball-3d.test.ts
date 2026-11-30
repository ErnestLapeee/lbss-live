import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { addBattedBall } from './batted-ball-3d';
import { buildTrajectory3D, fieldToWorld, resultColor } from './spray-chart-geometry';

function draw(hitType: 'fly_ball' | 'line_drive' | 'grounder' | 'pop_up', eventType: string) {
  const spot = { hitLocationX: 188.1, hitLocationY: 79.3, hitType };
  const trajectory = buildTrajectory3D(spot);
  const parent = new THREE.Group();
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
  const colorMaterial = (hex: string) => trackMaterial(new THREE.MeshBasicMaterial({ color: hex, side: THREE.DoubleSide }));
  addBattedBall(
    parent,
    {
      trajectory,
      landing: fieldToWorld(spot.hitLocationX, spot.hitLocationY, 0),
      color: resultColor(eventType === 'error' ? 'error' : eventType === 'single' ? 'hit' : 'out'),
      hitType,
      hitHardness: hitType === 'grounder' ? 'soft' : 'hard',
      showMarker: true,
      hitIndex: 4,
    },
    trackGeometry,
    colorMaterial,
    colorMaterial,
    trackMaterial(new THREE.MeshBasicMaterial({ color: 0x1e293b, side: THREE.BackSide })),
    trackMaterial,
  );
  return { parent, geometries, materials };
}

describe('batted ball meshes', () => {
  it('draws flies, pop-ups, and line drives as tubes and ground balls as dashes', () => {
    const fly = draw('fly_ball', 'single');
    const pop = draw('pop_up', 'fly_out');
    const line = draw('line_drive', 'single');
    const ground = draw('grounder', 'ground_out');
    const tubes = (group: THREE.Group) => group.children.filter((child): child is THREE.Mesh => (
      child instanceof THREE.Mesh && child.geometry.type === 'TubeGeometry'
    ));
    expect(tubes(fly.parent)).toHaveLength(3);
    expect(tubes(pop.parent)).toHaveLength(3);
    expect(tubes(line.parent)).toHaveLength(3);
    const grab = tubes(fly.parent).find((mesh) => mesh.material instanceof THREE.MeshBasicMaterial && mesh.material.opacity === 0);
    expect(grab?.userData.hitIndex).toBe(4);
    expect(tubes(ground.parent)).toHaveLength(0);
    expect(ground.parent.children.some((child) => child instanceof THREE.Mesh && child.geometry.type === 'BufferGeometry')).toBe(true);

    const coloredTube = (group: THREE.Group) => group.children.find((child): child is THREE.Mesh => (
      child instanceof THREE.Mesh
      && child.geometry.type === 'TubeGeometry'
      && child.material instanceof THREE.MeshBasicMaterial
      && child.material.side === THREE.DoubleSide
    ));
    const flyColor = coloredTube(fly.parent)?.material as THREE.MeshBasicMaterial;
    const outColor = coloredTube(pop.parent)?.material as THREE.MeshBasicMaterial;
    expect(flyColor.color.getHexString()).toBe('22c55e');
    expect(outColor.color.getHexString()).toBe('ef4444');

    const groundMarker = ground.parent.children.find((child) => child instanceof THREE.Mesh && child.geometry.type === 'BoxGeometry');
    const lineMarker = line.parent.children.find((child) => child instanceof THREE.Mesh && child.geometry.type === 'OctahedronGeometry');
    const flyMarker = fly.parent.children.find((child) => child instanceof THREE.Mesh && child.geometry.type === 'SphereGeometry');
    expect(groundMarker).toBeTruthy();
    expect(lineMarker).toBeTruthy();
    expect(flyMarker).toBeTruthy();

    for (const drawn of [fly, pop, line, ground]) {
      for (const geometry of drawn.geometries) geometry.dispose();
      for (const material of drawn.materials) material.dispose();
    }
  });
});
