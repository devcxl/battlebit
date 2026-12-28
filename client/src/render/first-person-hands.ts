import * as THREE from 'three';

export interface WeaponBoundsLike {
  min: [number, number, number] | number[];
  max: [number, number, number] | number[];
}

interface OrientedBox {
  center: [number, number, number];
  size: [number, number, number];
  rotation?: [number, number, number];
}

export interface FirstPersonHandsInfo {
  gloveBoxes: number;
  sleeveBoxes: number;
  gloveTriangles: number;
  sleeveTriangles: number;
  pistol: boolean;
}

export interface FirstPersonHands {
  group: THREE.Group;
  gloveMaterial: THREE.MeshStandardMaterial;
  sleeveMaterial: THREE.MeshStandardMaterial;
  info: FirstPersonHandsInfo;
  dispose: () => void;
}

function buildBoxGeometry(boxes: OrientedBox[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let offset = 0;
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const matrix = new THREE.Matrix4();
  const scale = new THREE.Vector3(1, 1, 1);
  const translation = new THREE.Vector3();
  for (const box of boxes) {
    const geometry = new THREE.BoxGeometry(box.size[0], box.size[1], box.size[2]);
    euler.set(box.rotation?.[0] ?? 0, box.rotation?.[1] ?? 0, box.rotation?.[2] ?? 0, 'XYZ');
    quat.setFromEuler(euler);
    translation.set(box.center[0], box.center[1], box.center[2]);
    matrix.compose(translation, quat, scale);
    geometry.applyMatrix4(matrix);
    const pos = geometry.getAttribute('position');
    const norm = geometry.getAttribute('normal');
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < pos.count; i += 1) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(norm.getX(i), norm.getY(i), norm.getZ(i));
      uvs.push(uv.getX(i), uv.getY(i));
    }
    const index = geometry.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i += 1) indices.push(index.getX(i) + offset);
    } else {
      for (let i = 0; i < pos.count; i += 1) indices.push(i + offset);
    }
    offset += pos.count;
    geometry.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.setIndex(indices);
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Procedural low-poly gloved hands + sleeves gripping the weapon model. All
 * coordinates are in weapon-local space (barrel toward -Z, right hand on the
 * grip, left hand on the handguard/foregrip; pistols use a two-hand grip).
 */
export function createFirstPersonHands(bounds: WeaponBoundsLike): FirstPersonHands {
  const min = [bounds.min[0], bounds.min[1], bounds.min[2]] as [number, number, number];
  const max = [bounds.max[0], bounds.max[1], bounds.max[2]] as [number, number, number];
  const length = Math.max(0.18, max[2] - min[2]);
  const pistol = length < 0.36;
  const bodyHeight = Math.min(0.12, Math.max(0.08, length * 0.13));
  const gripZ = max[2] - length * (pistol ? 0.3 : 0.25);
  const gripY = -bodyHeight * (pistol ? 0.7 : 1.0);

  const gloves: OrientedBox[] = [];
  const sleeves: OrientedBox[] = [];

  // Right hand wrapping the pistol grip.
  gloves.push({
    center: [0.042, gripY, gripZ],
    size: [0.078, 0.105, 0.095],
    rotation: [0.08, 0, -0.12],
  });
  for (let i = 0; i < 3; i += 1) {
    gloves.push({
      center: [0.01, gripY + (i - 1) * 0.03, gripZ - 0.056],
      size: [0.088, 0.026, 0.062],
      rotation: [0, 0, 0.05],
    });
  }
  gloves.push({
    center: [0.056, gripY + 0.03, gripZ + 0.012],
    size: [0.034, 0.07, 0.058],
    rotation: [0.2, 0.15, 0.25],
  });
  sleeves.push({
    center: [0.105, gripY - 0.135, gripZ + 0.17],
    size: [0.09, 0.09, 0.34],
    rotation: [0.85, 0.34, 0.08],
  });
  sleeves.push({
    center: [0.068, gripY - 0.012, gripZ + 0.035],
    size: [0.1, 0.1, 0.075],
    rotation: [0.55, 0.28, 0.08],
  });

  // Left hand: support handgun in a two-hand grip, or handguard on long guns.
  const supportZ = pistol ? gripZ + 0.015 : min[2] + length * 0.36;
  const supportY = pistol ? gripY - 0.06 : -bodyHeight * 0.55;
  gloves.push({
    center: [pistol ? 0.012 : -0.012, supportY, supportZ],
    size: [0.085, 0.062, pistol ? 0.1 : 0.115],
    rotation: [pistol ? 0.1 : -0.05, 0, pistol ? 0.15 : 0.06],
  });
  for (let i = 0; i < 3; i += 1) {
    gloves.push({
      center: [
        pistol ? 0.048 : 0.046,
        supportY + 0.012,
        supportZ + (i - 1) * 0.034,
      ],
      size: [0.055, 0.026, 0.03],
      rotation: [0, 0.25, 0.1],
    });
  }
  gloves.push({
    center: [pistol ? -0.032 : -0.058, supportY + 0.018, supportZ + 0.012],
    size: [0.032, 0.05, 0.06],
    rotation: [-0.2, 0.1, -0.2],
  });
  sleeves.push({
    center: [pistol ? -0.08 : -0.125, supportY - 0.13, supportZ + 0.19],
    size: [0.09, 0.09, 0.36],
    rotation: [0.85, -0.34, -0.08],
  });
  sleeves.push({
    center: [pistol ? 0.0 : -0.07, supportY - 0.014, supportZ + 0.04],
    size: [0.1, 0.1, 0.075],
    rotation: [0.55, -0.26, -0.06],
  });

  const gloveMaterial = new THREE.MeshStandardMaterial({
    color: 0x2c302b,
    roughness: 0.88,
    metalness: 0.03,
  });
  gloveMaterial.name = 'first-person:glove';
  const sleeveMaterial = new THREE.MeshStandardMaterial({
    color: 0x4b5641,
    roughness: 0.86,
    metalness: 0.02,
  });
  sleeveMaterial.name = 'first-person:sleeve';

  const gloveGeometry = buildBoxGeometry(gloves);
  const sleeveGeometry = buildBoxGeometry(sleeves);
  const gloveMesh = new THREE.Mesh(gloveGeometry, gloveMaterial);
  gloveMesh.name = 'first-person:gloves';
  gloveMesh.frustumCulled = false;
  gloveMesh.renderOrder = 11;
  const sleeveMesh = new THREE.Mesh(sleeveGeometry, sleeveMaterial);
  sleeveMesh.name = 'first-person:sleeves';
  sleeveMesh.frustumCulled = false;
  sleeveMesh.renderOrder = 11;

  const group = new THREE.Group();
  group.name = 'first-person:hands';
  group.add(sleeveMesh, gloveMesh);

  return {
    group,
    gloveMaterial,
    sleeveMaterial,
    info: {
      gloveBoxes: gloves.length,
      sleeveBoxes: sleeves.length,
      gloveTriangles: gloves.length * 12,
      sleeveTriangles: sleeves.length * 12,
      pistol,
    },
    dispose: () => {
      gloveGeometry.dispose();
      sleeveGeometry.dispose();
      gloveMaterial.dispose();
      sleeveMaterial.dispose();
    },
  };
}
