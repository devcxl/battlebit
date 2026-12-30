import type {
  BakedAnimation,
  BakedBundle,
  BakedMaterial,
  BakedModel,
  ModelBounds,
  ModelDocument,
  ModelManifest,
  ModelRegistry,
  ModelType,
} from './types';

export class ModelValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelValidationError';
  }
}

const MODEL_TYPES: ReadonlySet<string> = new Set(['character', 'weapon', 'vehicle', 'prop']);
const ANIM_PROPERTIES: Record<string, number> = {
  translation: 3,
  rotation: 4,
  scale: 3,
};
const SHA256_RE = /^[0-9a-f]{64}$/;
const TEXTURE_URI_RE = /^(procedural|cc0):\/\/.+/;

function fail(message: string): never {
  throw new ModelValidationError(message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNumberArray(value: unknown, minLength = 0): value is number[] {
  if (!Array.isArray(value) || value.length < minLength) return false;
  return value.every(isFiniteNumber);
}

function checkVec(value: unknown, length: number, label: string): void {
  if (!Array.isArray(value) || value.length !== length) {
    fail(`${label}: expected ${length} numbers`);
  }
  if (!value.every(isFiniteNumber)) fail(`${label}: non-finite value`);
}

function vecLength(value: unknown[], length: number): number {
  let sum = 0;
  for (let i = 0; i < length; i += 1) sum += (value[i] as number) ** 2;
  return Math.sqrt(sum);
}

function checkParentChain(
  index: number,
  parentOf: (idx: number) => number,
  label: string,
): void {
  const seen = new Set<number>([index]);
  let current = index;
  for (;;) {
    const parent = parentOf(current);
    if (parent === -1) return;
    if (parent < 0) fail(`${label}: invalid parent ${parent}`);
    if (seen.has(parent)) fail(`${label}: parent cycle detected`);
    seen.add(parent);
    current = parent;
  }
}

export function isAllowedTextureUri(uri: string): boolean {
  return TEXTURE_URI_RE.test(uri);
}

function validateBounds(raw: unknown, label: string): ModelBounds {
  if (!isObject(raw)) fail(`${label}: must be an object`);
  checkVec(raw.min, 3, `${label}.min`);
  checkVec(raw.max, 3, `${label}.max`);
  for (let i = 0; i < 3; i += 1) {
    if ((raw.min as number[])[i] > (raw.max as number[])[i]) {
      fail(`${label}: min[${i}] > max[${i}]`);
    }
  }
  return raw as unknown as ModelBounds;
}

/**
 * Client-side mirror of the authoritative Go validator in
 * server/internal/modelimport. Used by the build bake step and runtime fallbacks.
 */
export function validateModelDocument(raw: unknown): ModelDocument {
  if (!isObject(raw)) fail('model: must be an object');
  if (raw.schemaVersion !== 'battlebit.model/v1') {
    fail(`model schemaVersion = ${String(raw.schemaVersion)}, want battlebit.model/v1`);
  }
  if (!isNonEmptyString(raw.name)) fail('model: name is required');
  if (typeof raw.type !== 'string' || !MODEL_TYPES.has(raw.type)) {
    fail(`model: unsupported type ${String(raw.type)}`);
  }
  if (!isObject(raw.metadata)) fail('model: metadata is required');

  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) fail('model: nodes is required');
  const nodes = raw.nodes as unknown[];
  const nodeNames = new Set<string>();
  nodes.forEach((node, i) => {
    if (!isObject(node)) fail(`node ${i}: must be an object`);
    if (!isNonEmptyString(node.name)) fail(`node ${i}: name is required`);
    if (nodeNames.has(node.name)) fail(`node ${i}: duplicate name ${node.name}`);
    nodeNames.add(node.name);
    if (!isInteger(node.parent) || node.parent < -1 || node.parent >= nodes.length || node.parent === i) {
      fail(`node ${i}: invalid parent ${String(node.parent)}`);
    }
  });
  nodes.forEach((_, i) => {
    checkParentChain(i, (idx) => (nodes[idx] as Record<string, unknown>).parent as number, `node ${i}`);
  });

  if (!Array.isArray(raw.materials) || raw.materials.length === 0) {
    fail('model: at least one material is required');
  }
  const materials = raw.materials as unknown[];
  const materialNames = new Set<string>();
  materials.forEach((mat, i) => {
    if (!isObject(mat)) fail(`material ${i}: must be an object`);
    if (!isNonEmptyString(mat.name)) fail(`material ${i}: name is required`);
    if (materialNames.has(mat.name)) fail(`material ${i}: duplicate name ${mat.name}`);
    materialNames.add(mat.name);
    checkVec(mat.baseColorFactor, 4, `material ${i} baseColorFactor`);
    if (!isFiniteNumber(mat.metallicFactor)) fail(`material ${i}: metallicFactor must be finite`);
    if (!isFiniteNumber(mat.roughnessFactor)) fail(`material ${i}: roughnessFactor must be finite`);
    if (mat.textures !== undefined) {
      if (!Array.isArray(mat.textures)) fail(`material ${i}: textures must be an array`);
      mat.textures.forEach((tex, ti) => {
        if (!isObject(tex)) fail(`material ${i} texture ${ti}: must be an object`);
        if (!isNonEmptyString(tex.slot)) fail(`material ${i} texture ${ti}: slot is required`);
        if (!isNonEmptyString(tex.uri)) fail(`material ${i} texture ${ti}: uri is required`);
        if (!isAllowedTextureUri(tex.uri)) {
          fail(`material ${i} texture ${ti}: disallowed uri ${tex.uri}`);
        }
      });
    }
  });

  let jointCount = 0;
  if (raw.skeleton !== undefined) {
    const skeleton = raw.skeleton;
    if (!isObject(skeleton)) fail('skeleton: must be an object');
    if (!isNonEmptyString(skeleton.name)) fail('skeleton: name is required');
    if (!Array.isArray(skeleton.joints) || skeleton.joints.length === 0) {
      fail('skeleton: joints is required');
    }
    jointCount = skeleton.joints.length;
    const jointNames = new Set<string>();
    skeleton.joints.forEach((joint, i) => {
      if (!isObject(joint)) fail(`joint ${i}: must be an object`);
      if (!isNonEmptyString(joint.name)) fail(`joint ${i}: name is required`);
      if (jointNames.has(joint.name)) fail(`joint ${i}: duplicate name ${joint.name}`);
      jointNames.add(joint.name);
      if (!isInteger(joint.parent) || joint.parent < -1 || joint.parent >= jointCount || joint.parent === i) {
        fail(`joint ${i}: invalid parent ${String(joint.parent)}`);
      }
      checkVec(joint.translation, 3, `joint ${i} translation`);
      checkVec(joint.rotation, 4, `joint ${i} rotation`);
      checkVec(joint.scale, 3, `joint ${i} scale`);
    });
    skeleton.joints.forEach((_, i) => {
      checkParentChain(
        i,
        (idx) => (skeleton.joints as Array<Record<string, unknown>>)[idx].parent as number,
        `joint ${i}`,
      );
    });
  }

  if (!Array.isArray(raw.meshes) || raw.meshes.length === 0) {
    fail('model: at least one mesh is required');
  }
  const meshes = raw.meshes as unknown[];
  const meshNames = new Set<string>();
  meshes.forEach((mesh, i) => {
    if (!isObject(mesh)) fail(`mesh ${i}: must be an object`);
    if (!isNonEmptyString(mesh.name)) fail(`mesh ${i}: name is required`);
    if (meshNames.has(mesh.name)) fail(`mesh ${i}: duplicate name ${mesh.name}`);
    meshNames.add(mesh.name);
    if (!isInteger(mesh.node) || mesh.node < 0 || mesh.node >= nodes.length) {
      fail(`mesh ${i}: invalid node ${String(mesh.node)}`);
    }
    if (!isInteger(mesh.material) || mesh.material < 0 || mesh.material >= materials.length) {
      fail(`mesh ${i}: invalid material ${String(mesh.material)}`);
    }
    if (!Array.isArray(mesh.positions) || mesh.positions.length < 3) {
      fail(`mesh ${i}: at least 3 positions are required`);
    }
    const nV = mesh.positions.length;
    if (!Array.isArray(mesh.normals) || mesh.normals.length !== nV) {
      fail(`mesh ${i}: normals count must match positions (${nV})`);
    }
    if (!Array.isArray(mesh.uvs) || mesh.uvs.length !== nV) {
      fail(`mesh ${i}: uvs count must match positions (${nV})`);
    }
    mesh.positions.forEach((p, vi) => checkVec(p, 3, `mesh ${i} position ${vi}`));
    mesh.normals.forEach((n, vi) => {
      checkVec(n, 3, `mesh ${i} normal ${vi}`);
      if (vecLength(n as number[], 3) === 0) fail(`mesh ${i} normal ${vi} is zero`);
    });
    mesh.uvs.forEach((uv, vi) => checkVec(uv, 2, `mesh ${i} uv ${vi}`));
    if (!Array.isArray(mesh.indices) || mesh.indices.length === 0 || mesh.indices.length % 3 !== 0) {
      fail(`mesh ${i}: indices must be a non-empty multiple of 3`);
    }
    mesh.indices.forEach((idx, ii) => {
      if (!isInteger(idx) || idx < 0 || idx >= nV) {
        fail(`mesh ${i}: index ${ii} out of range (${String(idx)})`);
      }
    });
    if (mesh.skin !== undefined) {
      if (raw.skeleton === undefined) fail(`mesh ${i}: skin requires skeleton`);
      const skin = mesh.skin;
      if (!isObject(skin)) fail(`mesh ${i}: skin must be an object`);
      if (!Array.isArray(skin.joints) || skin.joints.length !== nV) {
        fail(`mesh ${i}: skin.joints must match vertex count ${nV}`);
      }
      if (!Array.isArray(skin.weights) || skin.weights.length !== nV) {
        fail(`mesh ${i}: skin.weights must match vertex count ${nV}`);
      }
      for (let vi = 0; vi < nV; vi += 1) {
        const joints = skin.joints[vi];
        const weights = skin.weights[vi];
        if (!Array.isArray(joints) || joints.length !== 4) fail(`mesh ${i}: vertex ${vi} joints must have 4 entries`);
        if (!Array.isArray(weights) || weights.length !== 4) fail(`mesh ${i}: vertex ${vi} weights must have 4 entries`);
        let sum = 0;
        for (let k = 0; k < 4; k += 1) {
          const joint = joints[k];
          if (!isInteger(joint) || joint < 0 || joint >= jointCount) {
            fail(`mesh ${i}: vertex ${vi} joint index out of range`);
          }
          const w = weights[k];
          if (!isFiniteNumber(w) || w < 0 || w > 1.000001) {
            fail(`mesh ${i}: vertex ${vi} weight ${k} invalid`);
          }
          sum += w as number;
        }
        if (Math.abs(sum - 1) > 1e-3) fail(`mesh ${i}: vertex ${vi} weights sum to ${sum}`);
      }
    }
  });

  if (raw.animations !== undefined) {
    if (!Array.isArray(raw.animations)) fail('animations: must be an array');
    const animNames = new Set<string>();
    raw.animations.forEach((anim, i) => {
      if (!isObject(anim)) fail(`animation ${i}: must be an object`);
      if (!isNonEmptyString(anim.name)) fail(`animation ${i}: name is required`);
      if (animNames.has(anim.name)) fail(`animation ${i}: duplicate name ${anim.name}`);
      animNames.add(anim.name);
      if (!isFiniteNumber(anim.duration) || anim.duration <= 0) {
        fail(`animation ${i}: duration must be > 0`);
      }
      if (!Array.isArray(anim.channels) || anim.channels.length === 0) {
        fail(`animation ${i}: channels is required`);
      }
      anim.channels.forEach((channel, ci) => {
        if (!isObject(channel)) fail(`animation ${i} channel ${ci}: must be an object`);
        const width = typeof channel.property === 'string' ? ANIM_PROPERTIES[channel.property] : undefined;
        if (width === undefined) {
          fail(`animation ${i} channel ${ci}: unsupported property ${String(channel.property)}`);
        }
        if (!isInteger(channel.joint) || channel.joint < 0 || channel.joint >= jointCount) {
          fail(`animation ${i} channel ${ci}: invalid joint ${String(channel.joint)}`);
        }
        if (!Array.isArray(channel.times) || channel.times.length === 0) {
          fail(`animation ${i} channel ${ci}: times is required`);
        }
        if (!Array.isArray(channel.values) || channel.values.length !== channel.times.length) {
          fail(`animation ${i} channel ${ci}: times/values length mismatch`);
        }
        let prev = -1;
        channel.times.forEach((t, k) => {
          if (!isFiniteNumber(t) || t < 0 || t > (anim.duration as number) + 1e-9 || t < prev) {
            fail(`animation ${i} channel ${ci}: invalid time at key ${k}`);
          }
          prev = t as number;
          const value = (channel.values as unknown[])[k];
          if (!isNumberArray(value, width as number) || value.length !== width) {
            fail(`animation ${i} channel ${ci}: key ${k} value width mismatch`);
          }
        });
      });
    });
  }

  if (raw.lods !== undefined) {
    if (!Array.isArray(raw.lods)) fail('lods: must be an array');
    let prevLevel = -1;
    raw.lods.forEach((lod, i) => {
      if (!isObject(lod)) fail(`lod ${i}: must be an object`);
      if (!isInteger(lod.level) || lod.level < 0 || lod.level <= prevLevel) {
        fail(`lod ${i}: levels must be strictly increasing`);
      }
      prevLevel = lod.level as number;
      if (i === 0 && lod.level !== 0) fail('lods must start at level 0');
      if (!isFiniteNumber(lod.screenRatio) || lod.screenRatio <= 0 || lod.screenRatio > 1) {
        fail(`lod ${i}: screenRatio must be in (0, 1]`);
      }
      if (!Array.isArray(lod.meshes) || lod.meshes.length === 0) {
        fail(`lod ${i}: meshes is required`);
      }
      lod.meshes.forEach((mi) => {
        if (!isInteger(mi) || mi < 0 || mi >= meshes.length) {
          fail(`lod ${i}: invalid mesh index ${String(mi)}`);
        }
      });
    });
  }

  if (raw.attachments !== undefined) {
    if (!Array.isArray(raw.attachments)) fail('attachments: must be an array');
    const names = new Set<string>();
    raw.attachments.forEach((att, i) => {
      if (!isObject(att)) fail(`attachment ${i}: must be an object`);
      if (!isNonEmptyString(att.name)) fail(`attachment ${i}: name is required`);
      if (names.has(att.name)) fail(`attachment ${i}: duplicate name ${att.name}`);
      names.add(att.name);
      if (!isInteger(att.node) || att.node < 0 || att.node >= nodes.length) {
        fail(`attachment ${i}: invalid node ${String(att.node)}`);
      }
      if (!isNonEmptyString(att.kind)) fail(`attachment ${i}: kind is required`);
      if (typeof att.used !== 'boolean') fail(`attachment ${i}: used must be boolean`);
    });
  }

  validateBounds(raw.bounds, 'bounds');
  return raw as unknown as ModelDocument;
}

export function validateModelManifest(raw: unknown): ModelManifest {
  if (!isObject(raw)) fail('manifest: must be an object');
  if (raw.schemaVersion !== 'battlebit.model-manifest/v1') {
    fail(`manifest schemaVersion = ${String(raw.schemaVersion)}`);
  }
  if (!isObject(raw.source)) fail('manifest: source is required');
  if (
    raw.source.kind !== 'local_game_unpack' &&
    raw.source.kind !== 'synthetic_fixture' &&
    raw.source.kind !== 'project_generated'
  ) {
    fail(`manifest: unsupported source.kind ${String(raw.source.kind)}`);
  }
  if (!isNonEmptyString(raw.source.gameVersion)) fail('manifest: source.gameVersion is required');
  if (raw.source.inputSha256 !== undefined && !SHA256_RE.test(String(raw.source.inputSha256))) {
    fail('manifest: source.inputSha256 must be 64 hex characters');
  }
  if (!isObject(raw.model)) fail('manifest: model is required');
  if (!isNonEmptyString(raw.model.name)) fail('manifest: model.name is required');
  if (typeof raw.model.type !== 'string' || !MODEL_TYPES.has(raw.model.type)) {
    fail(`manifest: unsupported model.type ${String(raw.model.type)}`);
  }
  if (raw.model.schemaVersion !== 'battlebit.model/v1') fail('manifest: model.schemaVersion invalid');
  if (!isNonEmptyString(raw.model.file)) fail('manifest: model.file is required');
  if (raw.model.file.startsWith('/') || raw.model.file.startsWith('\\') || raw.model.file.split(/[\\/]/).includes('..')) {
    fail('manifest: model.file must be relative and inside the manifest directory');
  }
  if (!raw.model.file.endsWith('.json') || raw.model.file.endsWith('.manifest.json')) {
    fail('manifest: model.file must be a model .json file');
  }
  if (!SHA256_RE.test(String(raw.model.sha256))) fail('manifest: model.sha256 must be 64 hex characters');
  if (!isInteger(raw.model.vertices) || raw.model.vertices <= 0) fail('manifest: model.vertices must be positive');
  if (!isInteger(raw.model.triangles) || raw.model.triangles <= 0) fail('manifest: model.triangles must be positive');
  if (raw.model.lodCount !== undefined && (!isInteger(raw.model.lodCount) || raw.model.lodCount < 0)) {
    fail('manifest: model.lodCount must be a non-negative integer');
  }
  if (!Array.isArray(raw.changes) || raw.changes.length === 0) fail('manifest: changes is required');
  raw.changes.forEach((change, i) => {
    if (!isObject(change)) fail(`manifest change ${i}: must be an object`);
    if (!isNonEmptyString(change.rule) || !isNonEmptyString(change.summary)) {
      fail(`manifest change ${i}: rule and summary are required`);
    }
  });
  if (!isObject(raw.compliance)) fail('manifest: compliance is required');
  if (raw.compliance.rawGameAssetsIncluded !== false) {
    fail('manifest: compliance.rawGameAssetsIncluded must be false');
  }
  return raw as unknown as ModelManifest;
}

export function validateModelRegistry(raw: unknown): ModelRegistry {
  if (!isObject(raw)) fail('registry: must be an object');
  if (raw.schemaVersion !== 'battlebit.model-registry/v1') {
    fail(`registry schemaVersion = ${String(raw.schemaVersion)}`);
  }
  if (!isObject(raw.models)) fail('registry: models is required');
  for (const [key, entry] of Object.entries(raw.models)) {
    if (!isObject(entry)) fail(`registry model ${key}: must be an object`);
    if (!isNonEmptyString(entry.manifest)) fail(`registry model ${key}: manifest is required`);
    if (entry.manifest.startsWith('/') || entry.manifest.split(/[\\/]/).includes('..')) {
      fail(`registry model ${key}: manifest must stay inside shared/models`);
    }
  }
  return raw as unknown as ModelRegistry;
}

function validateBakedAnimation(raw: unknown, vatHeight: number, label: string): BakedAnimation {
  if (!isObject(raw)) fail(`${label}: must be an object`);
  if (!isNonEmptyString(raw.name)) fail(`${label}: name is required`);
  if (!isFiniteNumber(raw.duration) || raw.duration <= 0) fail(`${label}: duration must be > 0`);
  if (!isInteger(raw.frameCount) || raw.frameCount < 1) fail(`${label}: frameCount must be >= 1`);
  if (!isInteger(raw.startRow) || raw.startRow < 0) fail(`${label}: startRow must be >= 0`);
  if ((raw.startRow as number) + (raw.frameCount as number) > vatHeight) {
    fail(`${label}: frame range exceeds VAT height`);
  }
  return raw as unknown as BakedAnimation;
}

function validateBakedMaterial(raw: unknown): BakedMaterial {
  if (!isObject(raw)) fail('baked material: must be an object');
  if (!isNonEmptyString(raw.name)) fail('baked material: name is required');
  checkVec(raw.baseColorFactor, 4, 'baked material baseColorFactor');
  if (!isFiniteNumber(raw.metallicFactor) || !isFiniteNumber(raw.roughnessFactor)) {
    fail('baked material: factors must be finite');
  }
  if (!Array.isArray(raw.textureUris) || !raw.textureUris.every((u) => typeof u === 'string')) {
    fail('baked material: textureUris must be string[]');
  }
  return raw as unknown as BakedMaterial;
}

export function validateBakedModel(raw: unknown): BakedModel {
  if (!isObject(raw)) fail('baked model: must be an object');
  if (raw.schemaVersion !== 'battlebit.model-baked/v1') {
    fail(`baked model schemaVersion = ${String(raw.schemaVersion)}`);
  }
  if (!isNonEmptyString(raw.name)) fail('baked model: name is required');
  if (typeof raw.type !== 'string' || !MODEL_TYPES.has(raw.type)) {
    fail(`baked model: unsupported type ${String(raw.type)}`);
  }
  if (!isObject(raw.source)) fail('baked model: source is required');
  if (!isNonEmptyString(raw.source.registryKey) || !isNonEmptyString(raw.source.manifest) || !isNonEmptyString(raw.source.model)) {
    fail('baked model: source fields are required');
  }
  if (!SHA256_RE.test(String(raw.source.modelSha256))) fail('baked model: source.modelSha256 invalid');

  const v = raw.vertexCount;
  if (!isInteger(v) || v < 3) fail('baked model: vertexCount must be >= 3');
  if (!isInteger(raw.triangleCount) || raw.triangleCount < 1) fail('baked model: triangleCount must be >= 1');
  if (!isNumberArray(raw.positions) || raw.positions.length !== v * 3) fail('baked model: positions length mismatch');
  if (!isNumberArray(raw.normals) || raw.normals.length !== v * 3) fail('baked model: normals length mismatch');
  if (!isNumberArray(raw.uvs) || raw.uvs.length !== v * 2) fail('baked model: uvs length mismatch');
  if (!isNumberArray(raw.indices) || raw.indices.length !== raw.triangleCount * 3) {
    fail('baked model: indices length mismatch');
  }
  (raw.indices as number[]).forEach((idx) => {
    if (!isInteger(idx) || idx < 0 || idx >= v) fail('baked model: index out of range');
  });
  if (!isNumberArray(raw.skinJoints) || raw.skinJoints.length !== v * 4) {
    fail('baked model: skinJoints length mismatch');
  }
  if (!isNumberArray(raw.skinWeights) || raw.skinWeights.length !== v * 4) {
    fail('baked model: skinWeights length mismatch');
  }
  (raw.skinJoints as number[]).forEach((joint) => {
    if (!isInteger(joint) || joint < 0) fail('baked model: invalid skin joint index');
  });
  (raw.skinWeights as number[]).forEach((w) => {
    if (w < 0 || w > 1.000001) fail('baked model: invalid skin weight');
  });
  validateBounds(raw.bounds, 'baked bounds');
  if (!isInteger(raw.jointCount) || raw.jointCount < 1) fail('baked model: jointCount must be >= 1');
  (raw.skinJoints as number[]).forEach((joint) => {
    if (joint >= (raw.jointCount as number)) fail('baked model: skin joint out of jointCount range');
  });
  if (raw.colors !== undefined) {
    if (!isNumberArray(raw.colors) || raw.colors.length !== v * 4) {
      fail('baked model: colors length mismatch');
    }
    (raw.colors as number[]).forEach((c, index) => {
      if (c < -1e-6 || c > 1.000001) fail('baked model: color component out of range');
      if (index % 4 === 3 && (c < 0 || c > 1.000001)) fail('baked model: invalid team tint mask');
    });
  }
  validateBakedMaterial(raw.material);
  if (!isObject(raw.vat)) fail('baked model: vat is required');
  const vat = raw.vat;
  if (!isInteger(vat.width) || vat.width < 2 || vat.width % 2 !== 0) {
    fail('baked model: vat.width must be a positive multiple of 2');
  }
  if (!isInteger(vat.height) || vat.height < 1) fail('baked model: vat.height must be >= 1');
  if (!isFiniteNumber(vat.fps) || vat.fps <= 0) fail('baked model: vat.fps must be > 0');
  if (vat.width !== (raw.jointCount as number) * 2) {
    fail('baked model: vat.width must equal jointCount * 2');
  }
  if (!isNumberArray(vat.data) || vat.data.length !== (vat.width as number) * (vat.height as number) * 4) {
    fail('baked model: vat.data length mismatch');
  }
  if (!Array.isArray(raw.animations) || raw.animations.length === 0) {
    fail('baked model: animations must not be empty');
  }
  if (raw.animations.length > 8) fail('baked model: at most 8 VAT animations are supported');
  raw.animations.forEach((anim, i) => validateBakedAnimation(anim, vat.height as number, `baked animation ${i}`));
  return raw as unknown as BakedModel;
}

export function validateBakedBundle(raw: unknown): BakedBundle {
  if (!isObject(raw)) fail('baked bundle: must be an object');
  if (raw.schemaVersion !== 'battlebit.model-baked-bundle/v1') {
    fail(`baked bundle schemaVersion = ${String(raw.schemaVersion)}`);
  }
  if (!isNonEmptyString(raw.generator)) fail('baked bundle: generator is required');
  if (!isObject(raw.models)) fail('baked bundle: models is required');
  const models: Record<string, BakedModel> = {};
  for (const [key, value] of Object.entries(raw.models)) {
    const model = validateBakedModel(value);
    if (model.source.registryKey !== key) {
      fail(`baked bundle model ${key}: source.registryKey mismatch`);
    }
    models[key] = model;
  }
  return { schemaVersion: 'battlebit.model-baked-bundle/v1', generator: raw.generator, models };
}

export function modelTypeOf(value: unknown): ModelType {
  if (typeof value === 'string' && MODEL_TYPES.has(value)) return value as ModelType;
  fail(`unsupported model type ${String(value)}`);
}

export function isModelType(value: unknown): value is ModelType {
  return typeof value === 'string' && MODEL_TYPES.has(value);
}

export { isObject as isPlainObject, isFiniteNumber as isFiniteNumberValue };
