import * as THREE from 'three';
import type { BakedModel } from './types';

/** Build a renderable BufferGeometry from baked JSON geometry/VAT skin data. */
export function buildGeometryFromBaked(baked: BakedModel): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(baked.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(baked.normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(baked.uvs, 2));
  geometry.setAttribute('aSkinIndex', new THREE.Float32BufferAttribute(baked.skinJoints, 4));
  geometry.setAttribute('aSkinWeight', new THREE.Float32BufferAttribute(baked.skinWeights, 4));
  if (baked.colors && baked.colors.length === baked.vertexCount * 4) {
    geometry.setAttribute('aPartColor', new THREE.Float32BufferAttribute(baked.colors, 4));
  }
  geometry.setIndex(baked.indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/** Attribute names attached per-instance by EntitiesRenderer for VAT animation state. */
export const INSTANCE_ANIM_ATTRIBUTE = 'aAnimState';
export const INSTANCE_TIME_ATTRIBUTE = 'aTimeOffset';

/** Attach dynamic per-instance animation state/time-offset attributes to a geometry. */
export function attachInstanceAttributes(
  geometry: THREE.BufferGeometry,
  capacity: number,
): void {
  const anim = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
  anim.setUsage(THREE.DynamicDrawUsage);
  const time = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
  time.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute(INSTANCE_ANIM_ATTRIBUTE, anim);
  geometry.setAttribute(INSTANCE_TIME_ATTRIBUTE, time);
}

export function getInstanceAnimAttribute(
  geometry: THREE.BufferGeometry,
): THREE.InstancedBufferAttribute | null {
  const attr = geometry.getAttribute(INSTANCE_ANIM_ATTRIBUTE);
  return attr instanceof THREE.InstancedBufferAttribute ? attr : null;
}

export function getInstanceTimeAttribute(
  geometry: THREE.BufferGeometry,
): THREE.InstancedBufferAttribute | null {
  const attr = geometry.getAttribute(INSTANCE_TIME_ATTRIBUTE);
  return attr instanceof THREE.InstancedBufferAttribute ? attr : null;
}
