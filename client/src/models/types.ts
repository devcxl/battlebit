export type ModelType = 'character' | 'weapon' | 'vehicle' | 'prop';

export type Vec2Tuple = [number, number];
export type Vec3Tuple = [number, number, number];
export type Vec4Tuple = [number, number, number, number];

export interface ModelNode {
  name: string;
  parent: number;
}

export interface ModelMeshSkin {
  joints: number[][];
  weights: number[][];
}

export interface ModelMesh {
  name: string;
  node: number;
  positions: number[][];
  normals: number[][];
  uvs: number[][];
  indices: number[];
  material: number;
  skin?: ModelMeshSkin;
}

export interface ModelTextureRef {
  slot: string;
  uri: string;
}

export interface ModelMaterial {
  name: string;
  baseColorFactor: Vec4Tuple;
  metallicFactor: number;
  roughnessFactor: number;
  textures?: ModelTextureRef[];
}

export interface ModelJoint {
  name: string;
  parent: number;
  translation: Vec3Tuple;
  rotation: Vec4Tuple;
  scale: Vec3Tuple;
}

export interface ModelSkeleton {
  name: string;
  joints: ModelJoint[];
}

export interface ModelAnimationChannel {
  joint: number;
  property: 'translation' | 'rotation' | 'scale';
  times: number[];
  values: number[][];
}

export interface ModelAnimation {
  name: string;
  duration: number;
  channels: ModelAnimationChannel[];
}

export interface ModelLod {
  level: number;
  screenRatio: number;
  meshes: number[];
}

export interface ModelAttachment {
  name: string;
  node: number;
  kind: string;
  used: boolean;
}

export interface ModelBounds {
  min: Vec3Tuple;
  max: Vec3Tuple;
}

export interface ModelDocument {
  schemaVersion: 'battlebit.model/v1';
  name: string;
  type: ModelType;
  metadata: {
    description?: string;
    tags?: string[];
    usedAnimations?: string[];
  };
  nodes: ModelNode[];
  meshes: ModelMesh[];
  materials: ModelMaterial[];
  skeleton?: ModelSkeleton;
  animations?: ModelAnimation[];
  lods?: ModelLod[];
  attachments?: ModelAttachment[];
  bounds: ModelBounds;
}

export interface ModelManifest {
  schemaVersion: 'battlebit.model-manifest/v1';
  source: {
    kind: 'local_game_unpack' | 'synthetic_fixture' | 'project_generated';
    gameVersion: string;
    inputName?: string;
    inputSha256?: string;
  };
  model: {
    name: string;
    type: ModelType;
    file: string;
    sha256: string;
    schemaVersion: 'battlebit.model/v1';
    vertices: number;
    triangles: number;
    lodCount?: number;
  };
  changes: Array<{ rule: string; summary: string }>;
  compliance: {
    rawGameAssetsIncluded: false;
    riskNotice?: string;
  };
}

export interface ModelRegistry {
  schemaVersion: 'battlebit.model-registry/v1';
  models: Record<string, { manifest: string; fallback?: string }>;
}

export interface BakedModelSource {
  registryKey: string;
  manifest: string;
  model: string;
  modelSha256: string;
}

export interface BakedMaterial {
  name: string;
  baseColorFactor: Vec4Tuple;
  metallicFactor: number;
  roughnessFactor: number;
  textureUris: string[];
}

export interface BakedAnimation {
  name: string;
  duration: number;
  frameCount: number;
  startRow: number;
}

/**
 * Build-time baked model package. Geometry is flattened from LOD0 meshes and
 * VAT stores per-joint animated delta matrices sampled by the vertex shader.
 */
export interface BakedModel {
  schemaVersion: 'battlebit.model-baked/v1';
  name: string;
  type: ModelType;
  source: BakedModelSource;
  vertexCount: number;
  triangleCount: number;
  /** Flat xyz bind-pose positions (length = vertexCount * 3). */
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
  /** Four joint indices/weights per vertex sampled by the VAT vertex shader. */
  skinJoints: number[];
  skinWeights: number[];
  bounds: ModelBounds;
  jointCount: number;
  material: BakedMaterial;
  /**
   * Optional per-vertex material partition colors (RGBA, length = vertexCount*4):
   * RGB is the baked material base color, A is the team-color mask (1 = apply
   * instanceColor team tint, 0 = untinted). Omitted on legacy single-material
   * models which keep the uBaseColor * instanceColor behavior.
   */
  colors?: number[];
  animations: BakedAnimation[];
  /**
   * VAT texture: width = jointCount * 2 (quaternion xyzw + translation xyz
   * packed into 2 RGBA texels per joint per frame), height = total animation frames.
   */
  vat: {
    width: number;
    height: number;
    fps: number;
    data: number[];
  };
}

export interface BakedBundle {
  schemaVersion: 'battlebit.model-baked-bundle/v1';
  generator: string;
  models: Record<string, BakedModel>;
}
