import { Matrix4, Quaternion, Vector3 } from 'three';
import type {
  BakedAnimation,
  BakedMaterial,
  BakedModel,
  BakedModelSource,
  ModelAnimation,
  ModelDocument,
  ModelJoint,
} from './types';

export const VAT_FPS = 20;
export const MAX_VAT_ANIMATIONS = 8;

export interface BakeModelOptions {
  fps?: number;
  source?: BakedModelSource;
}

interface LocalPose {
  translation: Vector3;
  rotation: Quaternion;
  scale: Vector3;
}

function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const scale = 10 ** digits;
  const rounded = Math.round(value * scale) / scale;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** VAT joint pose values are quantized to ~0.001 quaternion / 1cm translation. */
function roundVat(value: number): number {
  return roundTo(value, 3);
}

/** Geometry positions are quantized to 1cm (2 decimals) to keep the baked bundle compact. */
function roundGeometry(value: number): number {
  return roundTo(value, 2);
}

/** Normals/UVs/partition colors are quantized to 2 decimals (shader normalizes). */
function roundAux(value: number): number {
  return roundTo(value, 2);
}

function materialTeamTint(materialName: string): number {
  return materialName === 'team' || materialName.endsWith('_team') ? 1 : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function restPoseOfJoint(joint: ModelJoint): LocalPose {
  return {
    translation: new Vector3(joint.translation[0], joint.translation[1], joint.translation[2]),
    rotation: new Quaternion(
      joint.rotation[0],
      joint.rotation[1],
      joint.rotation[2],
      joint.rotation[3],
    ).normalize(),
    scale: new Vector3(joint.scale[0], joint.scale[1], joint.scale[2]),
  };
}

function clonePose(pose: LocalPose): LocalPose {
  return {
    translation: pose.translation.clone(),
    rotation: pose.rotation.clone(),
    scale: pose.scale.clone(),
  };
}

function sampleChannelValue(
  times: number[],
  values: number[][],
  time: number,
  width: number,
): number[] {
  if (times.length === 1 || time <= times[0]) {
    return values[0].slice(0, width);
  }
  const last = times.length - 1;
  if (time >= times[last]) {
    return values[last].slice(0, width);
  }
  let index = 0;
  while (index < last - 1 && times[index + 1] <= time) index += 1;
  const t0 = times[index];
  const t1 = times[index + 1];
  const span = t1 - t0;
  const alpha = span > 1e-9 ? (time - t0) / span : 0;
  const a = values[index];
  const b = values[index + 1];
  const out = new Array<number>(width);
  for (let i = 0; i < width; i += 1) {
    out[i] = a[i] + (b[i] - a[i]) * alpha;
  }
  return out;
}

function sampleQuaternion(
  times: number[],
  values: number[][],
  time: number,
): Quaternion {
  if (times.length === 1 || time <= times[0]) {
    const v = values[0];
    return new Quaternion(v[0], v[1], v[2], v[3]).normalize();
  }
  const last = times.length - 1;
  if (time >= times[last]) {
    const v = values[last];
    return new Quaternion(v[0], v[1], v[2], v[3]).normalize();
  }
  let index = 0;
  while (index < last - 1 && times[index + 1] <= time) index += 1;
  const t0 = times[index];
  const t1 = times[index + 1];
  const span = t1 - t0;
  const alpha = span > 1e-9 ? (time - t0) / span : 0;
  const a = values[index];
  const b = values[index + 1];
  const qa = new Quaternion(a[0], a[1], a[2], a[3]).normalize();
  const qb = new Quaternion(b[0], b[1], b[2], b[3]).normalize();
  return qa.slerp(qb, alpha).normalize();
}

function computePosesAtTime(
  restPoses: LocalPose[],
  animation: ModelAnimation | null,
  time: number,
): LocalPose[] {
  const poses = restPoses.map(clonePose);
  if (!animation) return poses;
  for (const channel of animation.channels) {
    const pose = poses[channel.joint];
    if (!pose) continue;
    if (channel.property === 'translation') {
      const value = sampleChannelValue(channel.times, channel.values, time, 3);
      pose.translation.set(value[0], value[1], value[2]);
    } else if (channel.property === 'rotation') {
      pose.rotation = sampleQuaternion(channel.times, channel.values, time);
    } else if (channel.property === 'scale') {
      const value = sampleChannelValue(channel.times, channel.values, time, 3);
      pose.scale.set(value[0], value[1], value[2]);
    }
  }
  return poses;
}

function computeWorldMatrices(joints: ModelJoint[], poses: LocalPose[]): Matrix4[] {
  const local = poses.map(
    (pose) => new Matrix4().compose(pose.translation, pose.rotation, pose.scale),
  );
  const world: Array<Matrix4 | undefined> = new Array(joints.length);
  const resolve = (index: number): Matrix4 => {
    const existing = world[index];
    if (existing) return existing;
    const parent = joints[index].parent;
    const matrix = new Matrix4();
    if (parent >= 0 && parent < joints.length) {
      matrix.multiplyMatrices(resolve(parent), local[index]);
    } else {
      matrix.copy(local[index]);
    }
    world[index] = matrix;
    return matrix;
  };
  return joints.map((_, index) => resolve(index));
}

function computeDeltaMatrices(
  joints: ModelJoint[],
  restPoses: LocalPose[],
  restWorld: Matrix4[],
  animation: ModelAnimation | null,
  time: number,
): Matrix4[] {
  const poses = computePosesAtTime(restPoses, animation, time);
  const world = computeWorldMatrices(joints, poses);
  return world.map((matrix, index) => {
    const inverseRest = restWorld[index].clone().invert();
    return matrix.clone().multiply(inverseRest);
  });
}

function identityDelta(): Matrix4[] {
  return [new Matrix4().identity()];
}

// Pack each joint delta as 2 RGBA texels: quaternion (xyzw) + translation
// (xyz, pad). Adjacent frames keep quaternion hemisphere continuity so linear
// interpolation in the VAT shader/CPU sampler never flips through zero.
function pushJointPose(
  data: number[],
  matrix: Matrix4,
  previous: Quaternion | null,
): Quaternion {
  const rotation = new Quaternion().setFromRotationMatrix(matrix).normalize();
  if (previous && rotation.x * previous.x + rotation.y * previous.y + rotation.z * previous.z + rotation.w * previous.w < 0) {
    rotation.set(-rotation.x, -rotation.y, -rotation.z, -rotation.w);
  }
  const translation = new Vector3().setFromMatrixPosition(matrix);
  data.push(
    roundVat(rotation.x),
    roundVat(rotation.y),
    roundVat(rotation.z),
    roundVat(rotation.w),
    roundTo(translation.x, 2),
    roundTo(translation.y, 2),
    roundTo(translation.z, 2),
    0,
  );
  return rotation.clone();
}

/**
 * Build-time bake: flattens LOD0 geometry, converts skin joints/weights, samples
 * skeleton animations into a compact per-joint delta-pose VAT (quaternion +
 * translation packed into 2 RGBA texels per joint per frame), and records
 * per-animation frame ranges.
 */
export function bakeModel(model: ModelDocument, options: BakeModelOptions = {}): BakedModel {
  const fps = options.fps ?? VAT_FPS;
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('bakeModel: fps must be > 0');

  const lod0 = model.lods?.find((lod) => lod.level === 0);
  const meshIndices = lod0 ? lod0.meshes : model.meshes.map((_, index) => index);

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const skinJoints: number[] = [];
  const skinWeights: number[] = [];
  const colors: number[] = [];
  const hasPartitions = model.materials.length > 1;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  for (const meshIndex of meshIndices) {
    const mesh = model.meshes[meshIndex];
    if (!mesh) throw new Error(`bakeModel: mesh index ${meshIndex} not found`);
    const material = model.materials[mesh.material] ?? model.materials[0];
    const tint = materialTeamTint(material?.name ?? '');
    const partColor = material?.baseColorFactor ?? [1, 1, 1, 1];
    const vertexOffset = positions.length / 3;
    for (let vi = 0; vi < mesh.positions.length; vi += 1) {
      const p = mesh.positions[vi];
      const n = mesh.normals[vi];
      const uv = mesh.uvs[vi];
      positions.push(roundGeometry(p[0]), roundGeometry(p[1]), roundGeometry(p[2]));
      normals.push(roundAux(n[0]), roundAux(n[1]), roundAux(n[2]));
      uvs.push(roundAux(uv[0]), roundAux(uv[1]));
      if (hasPartitions) {
        colors.push(
          roundAux(partColor[0]),
          roundAux(partColor[1]),
          roundAux(partColor[2]),
          tint,
        );
      }
      for (let axis = 0; axis < 3; axis += 1) {
        if (p[axis] < min[axis]) min[axis] = p[axis];
        if (p[axis] > max[axis]) max[axis] = p[axis];
      }
      if (mesh.skin) {
        const joints = mesh.skin.joints[vi];
        const weights = mesh.skin.weights[vi];
        skinJoints.push(joints[0], joints[1], joints[2], joints[3]);
        skinWeights.push(weights[0], weights[1], weights[2], weights[3]);
      } else {
        skinJoints.push(0, 0, 0, 0);
        skinWeights.push(1, 0, 0, 0);
      }
    }
    for (const index of mesh.indices) indices.push(index + vertexOffset);
  }

  if (positions.length === 0) throw new Error('bakeModel: model has no LOD0 geometry');
  for (let axis = 0; axis < 3; axis += 1) {
    if (!Number.isFinite(min[axis])) min[axis] = 0;
    if (!Number.isFinite(max[axis])) max[axis] = 0;
  }

  const vertexCount = positions.length / 3;
  const triangleCount = indices.length / 3;

  const firstMesh = model.meshes[meshIndices[0]];
  const sourceMaterial =
    model.materials[firstMesh?.material ?? 0] ?? model.materials[0];
  if (!sourceMaterial) throw new Error('bakeModel: model has no material');
  const material: BakedMaterial = {
    name: sourceMaterial.name,
    baseColorFactor: [
      sourceMaterial.baseColorFactor[0],
      sourceMaterial.baseColorFactor[1],
      sourceMaterial.baseColorFactor[2],
      sourceMaterial.baseColorFactor[3],
    ],
    metallicFactor: sourceMaterial.metallicFactor,
    roughnessFactor: sourceMaterial.roughnessFactor,
    textureUris: (sourceMaterial.textures ?? []).map((texture) => texture.uri),
  };

  const hasSkeleton = Boolean(model.skeleton && model.skeleton.joints.length > 0);
  const joints = hasSkeleton ? (model.skeleton as NonNullable<ModelDocument['skeleton']>).joints : [];
  const jointCount = hasSkeleton ? joints.length : 1;
  const restPoses = joints.map(restPoseOfJoint);
  const restWorld = hasSkeleton ? computeWorldMatrices(joints, restPoses) : [];

  for (let i = 0; i < skinJoints.length; i += 1) {
    if (skinJoints[i] >= jointCount) {
      throw new Error(`bakeModel: skin joint ${skinJoints[i]} exceeds joint count ${jointCount}`);
    }
  }

  const staticAnimation: ModelAnimation = { name: 'idle', duration: 1, channels: [] };
  const sourceAnimations =
    model.animations && model.animations.length > 0
      ? model.animations
      : [staticAnimation];
  if (sourceAnimations.length > MAX_VAT_ANIMATIONS) {
    throw new Error(
      `bakeModel: ${sourceAnimations.length} animations exceeds MAX_VAT_ANIMATIONS=${MAX_VAT_ANIMATIONS}`,
    );
  }

  const animations: BakedAnimation[] = [];
  const vatData: number[] = [];
  let startRow = 0;
  const vatWidth = jointCount * 2;

  for (const animation of sourceAnimations) {
    const frameCount = Math.max(2, Math.round(animation.duration * fps) + 1);
    animations.push({
      name: animation.name,
      duration: animation.duration,
      frameCount,
      startRow,
    });
    const previousQuats: Array<Quaternion | null> = new Array(jointCount).fill(null);
    for (let frame = 0; frame < frameCount; frame += 1) {
      const time = (animation.duration * frame) / (frameCount - 1);
      const deltas = hasSkeleton
        ? computeDeltaMatrices(joints, restPoses, restWorld, animation, time)
        : identityDelta();
      for (let joint = 0; joint < deltas.length; joint += 1) {
        previousQuats[joint] = pushJointPose(vatData, deltas[joint], previousQuats[joint]);
      }
    }
    startRow += frameCount;
  }

  const expectedLength = vatWidth * startRow * 4;
  if (vatData.length !== expectedLength) {
    throw new Error(`bakeModel: VAT length ${vatData.length} != ${expectedLength}`);
  }

  const source: BakedModelSource = options.source ?? {
    registryKey: '',
    manifest: '',
    model: '',
    modelSha256: '0'.repeat(64),
  };

  return {
    schemaVersion: 'battlebit.model-baked/v1',
    name: model.name,
    type: model.type,
    source,
    vertexCount,
    triangleCount,
    positions,
    normals,
    uvs,
    indices,
    skinJoints,
    skinWeights,
    bounds: { min, max },
    jointCount,
    material,
    ...(hasPartitions ? { colors } : {}),
    animations,
    vat: {
      width: vatWidth,
      height: startRow,
      fps,
      data: vatData,
    },
  };
}

export function findAnimationIndex(baked: BakedModel, name: string): number {
  return baked.animations.findIndex((animation) => animation.name === name);
}

export interface AnimationStateInput {
  anim: number;
  speed?: number;
}

/**
 * Resolve entity anim bits to a BakedModel animation index:
 * bit 7 marks vehicles; low bits select an animation state; state 0 falls back
 * to run while moving and idle otherwise (when those animations exist).
 */
export function resolveAnimationIndex(baked: BakedModel, input: AnimationStateInput): number {
  const count = baked.animations.length;
  if (count <= 0) return 0;
  const bits = input.anim & 0x7f;
  if (bits > 0) return Math.min(bits, count - 1);
  const moving = (input.speed ?? 0) > 0.1;
  if (moving) {
    const run = findAnimationIndex(baked, 'run');
    if (run >= 0) return run;
  }
  const idle = findAnimationIndex(baked, 'idle');
  if (idle >= 0) return idle;
  return 0;
}

/** Stable per-entity animation time offset in seconds ([0, 1)). */
export function instanceTimeOffset(id: number): number {
  const x = Math.sin(id * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function readVatTexel(
  baked: BakedModel,
  row: number,
  texel: number,
): [number, number, number, number] {
  const width = baked.vat.width;
  const offset = (row * width + texel) * 4;
  return [
    baked.vat.data[offset],
    baked.vat.data[offset + 1],
    baked.vat.data[offset + 2],
    baked.vat.data[offset + 3],
  ];
}

function vatFrameAtTime(animation: BakedAnimation, timeSeconds: number): {
  row0: number;
  row1: number;
  alpha: number;
} {
  const duration = Math.max(animation.duration, 1e-6);
  let localTime = timeSeconds % duration;
  if (localTime < 0) localTime += duration;
  const frames = Math.max(animation.frameCount, 1);
  const f = frames > 1 ? (localTime / duration) * (frames - 1) : 0;
  const f0 = Math.floor(f);
  const f1 = Math.min(f0 + 1, frames - 1);
  return {
    row0: animation.startRow + f0,
    row1: animation.startRow + f1,
    alpha: f - f0,
  };
}

function quatToMatrix(quaternion: [number, number, number, number], translation: [number, number, number]): number[] {
  let [x, y, z, w] = quaternion;
  const len = Math.hypot(x, y, z, w) || 1;
  x /= len;
  y /= len;
  z /= len;
  w /= len;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return [
    1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy), 0,
    2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx), 0,
    2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy), 0,
    translation[0], translation[1], translation[2], 1,
  ];
}

function sampleJointDelta(
  baked: BakedModel,
  jointIndex: number,
  row0: number,
  row1: number,
  alpha: number,
): number[] {
  const baseTexel = jointIndex * 2;
  const qa = readVatTexel(baked, row0, baseTexel);
  const qb = readVatTexel(baked, row1, baseTexel);
  const ta = readVatTexel(baked, row0, baseTexel + 1);
  const tb = readVatTexel(baked, row1, baseTexel + 1);
  const quat: [number, number, number, number] = [
    qa[0] + (qb[0] - qa[0]) * alpha,
    qa[1] + (qb[1] - qa[1]) * alpha,
    qa[2] + (qb[2] - qa[2]) * alpha,
    qa[3] + (qb[3] - qa[3]) * alpha,
  ];
  const translation: [number, number, number] = [
    ta[0] + (tb[0] - ta[0]) * alpha,
    ta[1] + (tb[1] - ta[1]) * alpha,
    ta[2] + (tb[2] - ta[2]) * alpha,
  ];
  return quatToMatrix(quat, translation);
}

export function sampleVatJointMatrix(
  baked: BakedModel,
  animationIndex: number,
  timeSeconds: number,
  jointIndex: number,
): number[] {
  const animation = baked.animations[clamp(animationIndex, 0, baked.animations.length - 1)];
  const frame = vatFrameAtTime(animation, timeSeconds);
  return sampleJointDelta(baked, jointIndex, frame.row0, frame.row1, frame.alpha);
}

/** CPU reference sampler matching the VAT vertex shader (linear blend skinning). */
export function sampleVatVertex(
  baked: BakedModel,
  animationIndex: number,
  timeSeconds: number,
  vertexIndex: number,
): [number, number, number] {
  if (vertexIndex < 0 || vertexIndex >= baked.vertexCount) {
    throw new Error(`sampleVatVertex: vertex ${vertexIndex} out of range`);
  }
  const animation = baked.animations[clamp(animationIndex, 0, baked.animations.length - 1)];
  const frame = vatFrameAtTime(animation, timeSeconds);
  const px = baked.positions[vertexIndex * 3];
  const py = baked.positions[vertexIndex * 3 + 1];
  const pz = baked.positions[vertexIndex * 3 + 2];
  let x = 0;
  let y = 0;
  let z = 0;
  let totalWeight = 0;
  const weightBase = vertexIndex * 4;
  for (let k = 0; k < 4; k += 1) {
    const weight = baked.skinWeights[weightBase + k];
    if (weight <= 1e-6) continue;
    const joint = baked.skinJoints[weightBase + k];
    const m = sampleJointDelta(baked, joint, frame.row0, frame.row1, frame.alpha);
    const tx = m[0] * px + m[4] * py + m[8] * pz + m[12];
    const ty = m[1] * px + m[5] * py + m[9] * pz + m[13];
    const tz = m[2] * px + m[6] * py + m[10] * pz + m[14];
    x += tx * weight;
    y += ty * weight;
    z += tz * weight;
    totalWeight += weight;
  }
  if (totalWeight <= 1e-6) return [px, py, pz];
  return [x, y, z];
}
