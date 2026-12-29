import * as THREE from 'three';
import rifleHandsUrl from '../assets/models/fp/rifle_hands.glb?url';

/**
 * CC0 first-person rifle + hands asset (OpenGameArt "Low Poly FPS Rifle and
 * Hands", Robin Lamb, CC0-1.0) loaded lazily through three's bundled
 * GLTFLoader. The raw GLB is ~57 KB with 3 skinned meshes, one `fire`
 * animation clip and no textures; runtime applies PBR materials and normalizes
 * it into the weapon-local meter space used by the procedural weapon layer.
 */
export const RIFLE_HANDS_ASSET_URL = rifleHandsUrl;
/** Normalized rifle length along -Z (meters). */
export const RIFLE_TARGET_LENGTH = 0.72;
/** Normalized top of gun (used to keep ADS below the screen centre). */
export const RIFLE_TOP_Y = 0.075;
/** Normalized muzzle tip Z (barrel points toward -Z). */
export const RIFLE_MUZZLE_Z = -0.62;

export interface RifleHandsSource {
  scene: THREE.Object3D;
  animations?: THREE.AnimationClip[];
}

export interface RifleHandsBounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface PreparedRifleHands {
  root: THREE.Group;
  bounds: RifleHandsBounds;
  animations: string[];
  fireClipName: string | null;
  materials: string[];
  meshCount: number;
  vertexCount: number;
  triangleCount: number;
  triggerFire: () => boolean;
  update: (dt: number) => void;
  setTimeScale: (scale: number) => void;
  dispose: () => void;
}

function materialRole(name: string): 'glove' | 'polymer' | 'gunmetal' {
  const lower = name.toLowerCase();
  if (lower.includes('hand') || lower.includes('skin') || lower.includes('glove')) return 'glove';
  if (lower.includes('wood') || lower.includes('polymer') || lower.includes('plastic')) return 'polymer';
  return 'gunmetal';
}

function createWeaponMaterial(role: 'glove' | 'polymer' | 'gunmetal'): THREE.MeshStandardMaterial {
  if (role === 'glove') {
    return new THREE.MeshStandardMaterial({
      name: 'first-person:gltf-glove',
      color: 0x76664e,
      roughness: 0.86,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
  }
  if (role === 'polymer') {
    return new THREE.MeshStandardMaterial({
      name: 'first-person:gltf-polymer',
      color: 0x5e664d,
      roughness: 0.68,
      metalness: 0.06,
      side: THREE.DoubleSide,
    });
  }
  return new THREE.MeshStandardMaterial({
    name: 'first-person:gltf-gunmetal',
    color: 0x6f7884,
    roughness: 0.42,
    metalness: 0.35,
    side: THREE.DoubleSide,
  });
}

/** Normalize and upgrade a loaded rifle GLB scene into a weapon-local rig. */
export function prepareRifleHands(source: RifleHandsSource): PreparedRifleHands {
  const scene = source.scene;
  scene.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(scene);
  if (rawBox.isEmpty()) {
    throw new Error('rifle GLB has empty bounds');
  }
  const rawSize = rawBox.getSize(new THREE.Vector3());
  const longest = Math.max(rawSize.x, rawSize.y, rawSize.z);
  const scale =
    rawSize.z > 1e-6 ? RIFLE_TARGET_LENGTH / rawSize.z : RIFLE_TARGET_LENGTH / Math.max(longest, 1e-6);
  const offset = new THREE.Vector3(
    0,
    RIFLE_TOP_Y - rawBox.max.y * scale,
    RIFLE_MUZZLE_Z - rawBox.min.z * scale,
  );

  const root = new THREE.Group();
  root.name = 'first-person:gltf-rifle';
  root.scale.setScalar(scale);
  root.position.copy(offset);
  root.add(scene);
  root.updateMatrixWorld(true);

  const min: [number, number, number] = [
    rawBox.min.x * scale + offset.x,
    rawBox.min.y * scale + offset.y,
    rawBox.min.z * scale + offset.z,
  ];
  const max: [number, number, number] = [
    rawBox.max.x * scale + offset.x,
    rawBox.max.y * scale + offset.y,
    rawBox.max.z * scale + offset.z,
  ];

  const materialNames = new Set<string>();
  const disposableMaterials: THREE.Material[] = [];
  const disposableGeometries: THREE.BufferGeometry[] = [];
  let meshCount = 0;
  let vertexCount = 0;
  let triangleCount = 0;

  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    meshCount += 1;
    const geometry = mesh.geometry;
    if (geometry) {
      disposableGeometries.push(geometry);
      const position = geometry.getAttribute('position');
      vertexCount += position?.count ?? 0;
      if (geometry.getIndex()) triangleCount += geometry.getIndex()!.count / 3;
      else triangleCount += (position?.count ?? 0) / 3;
    }
    const current = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const originalName = current?.name ?? '';
    const replacement = createWeaponMaterial(materialRole(originalName));
    disposableMaterials.push(replacement);
    materialNames.add(replacement.name);
    if (Array.isArray(mesh.material)) {
      for (const mat of mesh.material) mat.dispose();
    } else {
      mesh.material?.dispose();
    }
    mesh.material = replacement;
    mesh.frustumCulled = false;
    mesh.renderOrder = 10;
  });

  const clips = source.animations ?? [];
  const mixer = new THREE.AnimationMixer(scene);
  const fireClip = clips.find((clip) => clip.name === 'fire') ?? clips[0] ?? null;
  const fireAction = fireClip ? mixer.clipAction(fireClip) : null;
  if (fireAction) {
    fireAction.setLoop(THREE.LoopOnce, 1);
    fireAction.clampWhenFinished = false;
  }

  let disposed = false;
  return {
    root,
    bounds: { min, max },
    animations: clips.map((clip) => clip.name),
    fireClipName: fireClip?.name ?? null,
    materials: [...materialNames],
    meshCount,
    vertexCount,
    triangleCount,
    triggerFire: () => {
      if (disposed || !fireAction) return false;
      fireAction.reset();
      fireAction.play();
      return true;
    },
    update: (dt: number) => {
      if (disposed) return;
      mixer.update(Math.min(0.25, Math.max(0, dt)));
    },
    setTimeScale: (timeScale: number) => {
      mixer.timeScale = timeScale;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      mixer.stopAllAction();
      mixer.uncacheRoot(scene);
      root.removeFromParent();
      for (const material of new Set(disposableMaterials)) material.dispose();
      for (const geometry of new Set(disposableGeometries)) geometry.dispose();
    },
  };
}

/** Lazily import three's bundled GLTFLoader and load the local CC0 GLB. */
export async function loadRifleHandsSource(
  url: string = RIFLE_HANDS_ASSET_URL,
): Promise<RifleHandsSource> {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(url);
  return { scene: gltf.scene, animations: gltf.animations };
}
