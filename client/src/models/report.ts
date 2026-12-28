import type { BakedBundle, BakedModel, ModelType } from './types';
import {
  CHARACTER_CLASS_IDS,
  VEHICLE_TYPE_IDS,
  WEAPON_IDS,
} from './mappings';

const FLOAT_BYTES = 4;
/** Position(3) + normal(3) + uv(2) + skinJoints(4) + skinWeights(4). */
const VERTEX_ATTR_FLOATS = 3 + 3 + 2 + 4 + 4;
/** InstancedMesh: instanceMatrix(16) + instanceColor(3) + anim(1) + time(1). */
const INSTANCE_FLOATS = 16 + 3 + 1 + 1;

export interface ModelVramEstimate {
  name: string;
  type: ModelType;
  vertexCount: number;
  triangleCount: number;
  geometryBytes: number;
  vatBytes: number;
  jsonBytes: number;
}

export interface ModelAssetReport {
  modelCount: number;
  counts: { character: number; weapon: number; vehicle: number; prop: number };
  totals: { vertices: number; triangles: number; geometryBytes: number; vatBytes: number; jsonBytes: number };
  models: ModelVramEstimate[];
  instanceBuffers: {
    characters: { layers: number; capacity: number; bytes: number };
    vehicles: { layers: number; capacity: number; bytes: number };
    weapons: { layers: number; capacity: number; bytes: number };
    totalBytes: number;
  };
  totalVramBytes: number;
}

export function estimateBakedModel(baked: BakedModel): ModelVramEstimate {
  const geometryBytes =
    baked.vertexCount * (VERTEX_ATTR_FLOATS + (baked.colors ? 4 : 0)) * FLOAT_BYTES +
    baked.triangleCount * 3 * 4;
  const vatBytes = baked.vat.width * baked.vat.height * 4 * FLOAT_BYTES;
  const jsonBytes = new TextEncoder().encode(JSON.stringify(baked)).length;
  return {
    name: baked.name,
    type: baked.type,
    vertexCount: baked.vertexCount,
    triangleCount: baked.triangleCount,
    geometryBytes,
    vatBytes,
    jsonBytes,
  };
}

export function estimateInstanceBufferBytes(layers: number, capacity: number): number {
  return layers * capacity * INSTANCE_FLOATS * FLOAT_BYTES;
}

/** Build a VRAM/size report from the baked bundle for docs and tests. */
export function buildModelAssetReport(
  bundle: BakedBundle,
  options: {
    characterCapacity?: number;
    vehicleCapacity?: number;
    weaponCapacity?: number;
  } = {},
): ModelAssetReport {
  const characterCapacity = options.characterCapacity ?? 512;
  const vehicleCapacity = options.vehicleCapacity ?? 128;
  const weaponCapacity = options.weaponCapacity ?? characterCapacity;
  const models = Object.values(bundle.models).map(estimateBakedModel);
  const counts = { character: 0, weapon: 0, vehicle: 0, prop: 0 };
  const totals = { vertices: 0, triangles: 0, geometryBytes: 0, vatBytes: 0, jsonBytes: 0 };
  for (const m of models) {
    counts[m.type] += 1;
    totals.vertices += m.vertexCount;
    totals.triangles += m.triangleCount;
    totals.geometryBytes += m.geometryBytes;
    totals.vatBytes += m.vatBytes;
    totals.jsonBytes += m.jsonBytes;
  }
  const charLayers = CHARACTER_CLASS_IDS.length;
  const vehicleLayers = VEHICLE_TYPE_IDS.length;
  const weaponLayers = WEAPON_IDS.length;
  const charBytes = estimateInstanceBufferBytes(charLayers, characterCapacity);
  const vehicleBytes = estimateInstanceBufferBytes(vehicleLayers, vehicleCapacity);
  const weaponBytes = estimateInstanceBufferBytes(weaponLayers, weaponCapacity);
  return {
    modelCount: models.length,
    counts,
    totals,
    models,
    instanceBuffers: {
      characters: { layers: charLayers, capacity: characterCapacity, bytes: charBytes },
      vehicles: { layers: vehicleLayers, capacity: vehicleCapacity, bytes: vehicleBytes },
      weapons: { layers: weaponLayers, capacity: weaponCapacity, bytes: weaponBytes },
      totalBytes: charBytes + vehicleBytes + weaponBytes,
    },
    totalVramBytes: totals.geometryBytes + totals.vatBytes + charBytes + vehicleBytes + weaponBytes,
  };
}

export interface Stress256Estimate {
  characters: number;
  vehicles: number;
  weapons: number;
  characterDrawCalls: number;
  vehicleDrawCalls: number;
  weaponDrawCalls: number;
  totalEntityDrawCalls: number;
  totalEntityTriangles: number;
  characterTriangles: number;
  vehicleTriangles: number;
  weaponTriangles: number;
}

/**
 * Estimate the deterministic 240 characters + 16 vehicles + 240 third-person
 * weapons distribution used by BenchmarkScenario and the visual check.
 */
export function estimateStress256(bundle: BakedBundle): Stress256Estimate {
  const characters = 240;
  const vehicles = 16;
  let characterTriangles = 0;
  let vehicleTriangles = 0;
  let weaponTriangles = 0;
  const activeClasses = new Set<string>();
  const activeVehicleTypes = new Set<string>();
  const activeWeapons = new Set<string>();
  for (let i = 0; i < characters + vehicles; i += 1) {
    const isVehicle = i >= characters;
    if (isVehicle) {
      const type = VEHICLE_TYPE_IDS[(i - characters) % VEHICLE_TYPE_IDS.length];
      const model = bundle.models[`vehicle:${type}`];
      if (model) {
        activeVehicleTypes.add(type);
        vehicleTriangles += model.triangleCount;
      }
    } else {
      const classId = CHARACTER_CLASS_IDS[i % CHARACTER_CLASS_IDS.length];
      const charModel = bundle.models[`character:${classId}`];
      if (charModel) {
        activeClasses.add(classId);
        characterTriangles += charModel.triangleCount;
      }
      const weaponId = WEAPON_IDS[i % WEAPON_IDS.length];
      const weaponModel = bundle.models[`weapon:${weaponId}`];
      if (weaponModel) {
        activeWeapons.add(weaponId);
        weaponTriangles += weaponModel.triangleCount;
      }
    }
  }
  const totalEntityDrawCalls = activeClasses.size + activeVehicleTypes.size + activeWeapons.size;
  return {
    characters,
    vehicles,
    weapons: characters,
    characterDrawCalls: activeClasses.size,
    vehicleDrawCalls: activeVehicleTypes.size,
    weaponDrawCalls: activeWeapons.size,
    totalEntityDrawCalls,
    totalEntityTriangles: characterTriangles + vehicleTriangles + weaponTriangles,
    characterTriangles,
    vehicleTriangles,
    weaponTriangles,
  };
}
