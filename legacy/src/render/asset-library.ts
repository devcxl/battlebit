import {
  type BufferGeometry,
  Group,
  type Material,
  Mesh,
  type Object3D,
  Texture,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { CharacterModelAsset } from './entity-visual';
import enemyCharacterUrl from '../assets/models/characters/enemy-swat.glb?url';
import allyCharacterUrl from '../assets/models/characters/ally-worker.glb?url';
import rifleUrl from '../assets/models/weapons/rifle.glb?url';
import smgUrl from '../assets/models/weapons/smg.glb?url';
import pistolUrl from '../assets/models/weapons/pistol.glb?url';

export interface VisualAssetLibrary {
  characters: Partial<Record<'red' | 'blue', CharacterModelAsset>>;
  weapons: Partial<Record<'rifle' | 'smg' | 'pistol', Object3D>>;
}

/** 加载本地 CC0 GLB；单个资源不可用时调用方继续使用程序化回退。 */
export async function loadVisualAssetLibrary(): Promise<VisualAssetLibrary> {
  const loader = new GLTFLoader();
  const [enemy, ally, rifle, smg, pistol] = await Promise.all([
    loadCharacter(loader, enemyCharacterUrl),
    loadCharacter(loader, allyCharacterUrl),
    loadModel(loader, rifleUrl),
    loadModel(loader, smgUrl),
    loadModel(loader, pistolUrl),
  ]);
  return {
    characters: { ...(enemy ? { red: enemy } : {}), ...(ally ? { blue: ally } : {}) },
    weapons: { ...(rifle ? { rifle } : {}), ...(smg ? { smg } : {}), ...(pistol ? { pistol } : {}) },
  };
}

/** 释放缓存的源模型；调用前必须先移除所有共享源模型的实例。 */
export function disposeVisualAssetLibrary(assets: VisualAssetLibrary | null): void {
  if (!assets) return;
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const sources = [
    ...Object.values(assets.characters).map((character) => character?.scene),
    ...Object.values(assets.weapons),
  ];
  for (const source of sources) {
    source?.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      geometries.add(object.geometry);
      const meshMaterials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of meshMaterials) {
        materials.add(material);
        for (const value of Object.values(material)) {
          if (value instanceof Texture) textures.add(value);
        }
      }
    });
  }
  for (const geometry of geometries) geometry.dispose();
  for (const texture of textures) texture.dispose();
  for (const material of materials) material.dispose();
}

async function loadCharacter(loader: GLTFLoader, url: string): Promise<CharacterModelAsset | undefined> {
  try {
    const gltf = await loader.loadAsync(url);
    configureModel(gltf.scene);
    return { scene: gltf.scene, animations: gltf.animations };
  } catch {
    return undefined;
  }
}

async function loadModel(loader: GLTFLoader, url: string): Promise<Group | undefined> {
  try {
    const gltf = await loader.loadAsync(url);
    configureModel(gltf.scene);
    return gltf.scene;
  } catch {
    return undefined;
  }
}

function configureModel(model: Object3D): void {
  model.traverse((object) => {
    if (object instanceof Mesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
}
