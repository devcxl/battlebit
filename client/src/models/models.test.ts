import * as THREE from 'three';
import syntheticCharacterRaw from '../../../shared/models/examples/synthetic_character.json';
import syntheticCharacterManifestRaw from '../../../shared/models/examples/synthetic_character.manifest.json';
import syntheticVehicleRaw from '../../../shared/models/examples/synthetic_vehicle.json';
import syntheticWeaponRaw from '../../../shared/models/examples/synthetic_weapon.json';
import registryRaw from '../../../shared/models/registry.json';
import bakedBundleRaw from '../../../shared/models/baked/models.baked.json';
import {
  ModelValidationError,
  validateBakedBundle,
  validateBakedModel,
  validateModelDocument,
  validateModelManifest,
  validateModelRegistry,
} from './validate';
import {
  VAT_FPS,
  bakeModel,
  findAnimationIndex,
  instanceTimeOffset,
  resolveAnimationIndex,
  sampleVatJointMatrix,
  sampleVatVertex,
} from './vat-baker';
import { createModelCatalog } from './catalog';
import { getDefaultModelCatalog } from './default-catalog';
import { createVatMaterial, createVatTexture } from '../render/vat-material';
import type { ModelDocument } from './types';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('model document and manifest validation', () => {
  it('validates the synthetic fixture, manifest and registry', () => {
    const model = validateModelDocument(syntheticCharacterRaw);
    expect(model.schemaVersion).toBe('battlebit.model/v1');
    expect(model.meshes).toHaveLength(2);
    expect(model.skeleton?.joints).toHaveLength(3);

    const manifest = validateModelManifest(syntheticCharacterManifestRaw);
    expect(manifest.model.name).toBe('synthetic_character');
    expect(manifest.compliance.rawGameAssetsIncluded).toBe(false);

    const registry = validateModelRegistry(registryRaw);
    expect(registry.models.character.manifest).toContain('synthetic_character.manifest.json');
    expect(Object.keys(registry.models).length).toBe(58);
    expect(registry.models['character:assault'].manifest).toBe('characters/assault.manifest.json');
    expect(registry.models['weapon:m4a1'].manifest).toBe('weapons/m4a1.manifest.json');
    expect(registry.models['vehicle:helicopter'].manifest).toBe('vehicles/helicopter.manifest.json');
    expect(registry.models.character).toBeTruthy();
    expect(registry.models.vehicle).toBeTruthy();
    expect(registry.models.weapon).toBeTruthy();

    expect(validateModelDocument(syntheticVehicleRaw).type).toBe('vehicle');
    expect(validateModelDocument(syntheticWeaponRaw).type).toBe('weapon');
  });

  it('rejects malformed models (index range, bad weights, disallowed textures)', () => {
    const badIndex = clone(syntheticCharacterRaw) as unknown as Record<string, unknown>;
    (badIndex.meshes as Array<Record<string, unknown>>)[0].indices = [0, 1, 99];
    expect(() => validateModelDocument(badIndex)).toThrow(ModelValidationError);

    const badWeight = clone(syntheticCharacterRaw) as unknown as Record<string, unknown>;
    const skin = (badWeight.meshes as Array<Record<string, unknown>>)[0].skin as {
      weights: number[][];
    };
    skin.weights[0] = [0.5, 0.5, 0.5, 0];
    expect(() => validateModelDocument(badWeight)).toThrow(/weights sum/);

    const badTexture = clone(syntheticCharacterRaw) as unknown as Record<string, unknown>;
    const materials = badTexture.materials as Array<Record<string, unknown>>;
    materials[0].textures = [{ slot: 'baseColor', uri: 'original://body.png' }];
    expect(() => validateModelDocument(badTexture)).toThrow(/disallowed uri/);

    const badDur = clone(syntheticCharacterRaw) as unknown as Record<string, unknown>;
    (badDur.animations as Array<Record<string, unknown>>)[0].duration = 0;
    expect(() => validateModelDocument(badDur)).toThrow(/duration/);
  });

  it('rejects malformed manifests and registries', () => {
    const badManifest = clone(syntheticCharacterManifestRaw) as unknown as Record<string, unknown>;
    (badManifest.model as Record<string, unknown>).sha256 = 'not-a-sha';
    expect(() => validateModelManifest(badManifest)).toThrow(/sha256/);

    const rawAssets = clone(syntheticCharacterManifestRaw) as unknown as Record<string, unknown>;
    (rawAssets.compliance as Record<string, unknown>).rawGameAssetsIncluded = true;
    expect(() => validateModelManifest(rawAssets)).toThrow(/rawGameAssetsIncluded/);

    const badRegistry = clone(registryRaw) as unknown as Record<string, unknown>;
    (badRegistry.models as Record<string, Record<string, unknown>>).character.manifest = '../escape.json';
    expect(() => validateModelRegistry(badRegistry)).toThrow(/inside shared\/models/);
  });
});

describe('VAT baking from JSON model data', () => {
  it('bakes LOD0 geometry and per-joint VAT frame ranges deterministically', () => {
    const model = validateModelDocument(syntheticCharacterRaw);
    const baked = bakeModel(model, { fps: VAT_FPS });
    expect(baked.vertexCount).toBe(16);
    expect(baked.triangleCount).toBe(12);
    expect(baked.positions).toHaveLength(16 * 3);
    expect(baked.normals).toHaveLength(16 * 3);
    expect(baked.uvs).toHaveLength(16 * 2);
    expect(baked.indices).toHaveLength(12 * 3);
    expect(baked.skinJoints).toHaveLength(16 * 4);
    expect(baked.skinWeights).toHaveLength(16 * 4);
    expect(baked.jointCount).toBe(3);
    expect(baked.animations.map((a) => a.name)).toEqual(['idle', 'run']);
    expect(baked.animations[0].frameCount).toBe(21); // round(1s * 20fps) + 1
    expect(baked.animations[0].startRow).toBe(0);
    expect(baked.animations[1].startRow).toBe(21);
    expect(baked.vat.width).toBe(3 * 4);
    expect(baked.vat.height).toBe(42);
    expect(baked.vat.data).toHaveLength(12 * 42 * 4);
    expect(baked.material.name).toBe('mat_suit');
    expect(baked.material.baseColorFactor).toEqual([0.45, 0.5, 0.4, 1]);

    const again = bakeModel(model, { fps: VAT_FPS });
    expect(JSON.stringify(again)).toBe(JSON.stringify(baked));
  });

  it('produces baked fixtures for all registry entries and keeps committed bundle in sync', () => {
    const bundle = validateBakedBundle(bakedBundleRaw);
    expect(Object.keys(bundle.models).length).toBe(58);
    const character = bundle.models.character;
    const rebuilt = bakeModel(validateModelDocument(syntheticCharacterRaw), {
      source: character.source,
    });
    expect(rebuilt).toEqual(character);

    const vehicle = bundle.models.vehicle;
    expect(vehicle.jointCount).toBe(1);
    expect(vehicle.animations.map((a) => a.name)).toEqual(['idle']);
    expect(vehicle.triangleCount).toBe(6);
    expect(vehicle.vat.width).toBe(4);
    expect(vehicle.vat.height).toBe(21);

    const weapon = bundle.models.weapon;
    expect(weapon.type).toBe('weapon');
    expect(weapon.triangleCount).toBe(6);
    expect(weapon.positions).toHaveLength(8 * 3);
  });

  it('samples VAT matrices and skinned vertices on CPU with idle/run displacement', () => {
    const baked = bakeModel(validateModelDocument(syntheticCharacterRaw));
    const idle = findAnimationIndex(baked, 'idle');
    const run = findAnimationIndex(baked, 'run');
    expect(idle).toBe(0);
    expect(run).toBe(1);

    const base: [number, number, number] = [
      baked.positions[0],
      baked.positions[1],
      baked.positions[2],
    ];
    const atRest = sampleVatVertex(baked, idle, 0, 0);
    expect(atRest[0]).toBeCloseTo(base[0], 5);
    expect(atRest[1]).toBeCloseTo(base[1], 5);
    expect(atRest[2]).toBeCloseTo(base[2], 5);

    const idleMid = sampleVatVertex(baked, idle, 0.5, 0);
    const runMid = sampleVatVertex(baked, run, 0.5, 0);
    expect(idleMid[1]).toBeCloseTo(base[1] + 0.01, 4);
    expect(runMid[1]).toBeCloseTo(base[1] - 0.01, 4);
    expect(idleMid[1] - runMid[1]).toBeCloseTo(0.02, 4);

    // Head vertices inherit the spine translation through the joint hierarchy.
    const headBase = baked.positions[8 * 3 + 1];
    const headIdle = sampleVatVertex(baked, idle, 0.5, 8);
    expect(headIdle[1]).toBeCloseTo(headBase + 0.01, 4);

    // Identity rest-pose delta matrix at t=0 for root/spine.
    const joint0 = sampleVatJointMatrix(baked, idle, 0, 0);
    expect(joint0[0]).toBeCloseTo(1, 5);
    expect(joint0[5]).toBeCloseTo(1, 5);
    expect(joint0[12]).toBeCloseTo(0, 5);
    const spineMid = sampleVatJointMatrix(baked, idle, 0.5, 1);
    expect(spineMid[13]).toBeCloseTo(0.01, 5);

    // Animation loops and time offsets shift phase deterministically.
    expect(sampleVatVertex(baked, run, 0.5, 0)[1]).toBeCloseTo(
      sampleVatVertex(baked, run, 1.5, 0)[1],
      5,
    );
    expect(sampleVatVertex(baked, run, 0.25, 0)[1]).not.toBeCloseTo(
      sampleVatVertex(baked, run, 0.75, 0)[1],
      4,
    );
    const offsetA = instanceTimeOffset(1);
    const offsetB = instanceTimeOffset(2);
    expect(offsetA).toBeGreaterThanOrEqual(0);
    expect(offsetA).toBeLessThan(1);
    expect(offsetA).not.toBe(offsetB);
  });

  it('resolves animation state from entity anim bits and movement speed', () => {
    const baked = bakeModel(validateModelDocument(syntheticCharacterRaw));
    expect(resolveAnimationIndex(baked, { anim: 0, speed: 0 })).toBe(0); // idle
    expect(resolveAnimationIndex(baked, { anim: 0, speed: 2 })).toBe(1); // moving -> run
    expect(resolveAnimationIndex(baked, { anim: 1, speed: 0 })).toBe(1); // explicit state
    const vehicle = bakeModel(validateModelDocument(syntheticVehicleRaw));
    expect(resolveAnimationIndex(vehicle, { anim: 0x80, speed: 5 })).toBe(0);
  });

  it('builds a float DataTexture and VAT shader material from baked data', () => {
    const baked = bakeModel(validateModelDocument(syntheticCharacterRaw));
    const texture = createVatTexture(baked);
    expect(texture).toBeInstanceOf(THREE.DataTexture);
    expect(texture.image.width).toBe(12);
    expect(texture.image.height).toBe(42);
    expect(texture.type).toBe(THREE.FloatType);
    expect(texture.format).toBe(THREE.RGBAFormat);
    expect((texture.image.data as Float32Array).length).toBe(baked.vat.data.length);
    expect(texture.image.data![0]).toBeCloseTo(baked.vat.data[0], 6);
    texture.dispose();

    const material = createVatMaterial(baked);
    expect(material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(material.uniforms.uVatTexture.value).toBeInstanceOf(THREE.DataTexture);
    expect(material.uniforms.uVatSize.value.x).toBe(12);
    expect(material.uniforms.uVatSize.value.y).toBe(42);
    expect(material.uniforms.uAnimInfo.value).toHaveLength(8);
    expect(material.uniforms.uAnimInfo.value[0].toArray()).toEqual([0, 21, 1, VAT_FPS]);
    expect(material.uniforms.uAnimInfo.value[1].toArray()).toEqual([21, 21, 1, VAT_FPS]);
    expect(material.uniforms.uBaseColor.value.toArray()).toEqual([0.45, 0.5, 0.4]);
    expect(material.vertexShader).toContain('uVatTexture');
    expect(material.vertexShader).toContain('aSkinWeight');
    expect(material.vertexShader).toContain('aSkinIndex');
    expect(material.vertexShader).toContain('aAnimState');
    expect(material.vertexShader).toContain('aTimeOffset');
    expect(material.fragmentShader).toContain('uBaseColor');
    expect(material.userData.modelMaterial.name).toBe('mat_suit');
  });
});

describe('model catalog and fallback behaviour', () => {
  it('loads the default baked catalog from the shared manifest pipeline', () => {
    const catalog = getDefaultModelCatalog();
    expect(catalog.errors).toEqual([]);
    expect(catalog.keys().length).toBe(58);
    expect(catalog.get('character')?.name).toBe('synthetic_character');
    expect(catalog.get('vehicle')?.name).toBe('synthetic_vehicle');
    expect(catalog.get('weapon')?.name).toBe('synthetic_weapon');
    expect(catalog.get('character:assault')?.name).toBe('assault');
    expect(catalog.get('vehicle:apc')?.name).toBe('apc');
    expect(catalog.get('weapon:m4a1')?.name).toBe('m4a1');
  });

  it('skips missing/invalid models and reports errors without throwing', () => {
    expect(createModelCatalog(null).get('character')).toBeNull();
    expect(createModelCatalog('garbage').errors.length).toBeGreaterThan(0);
    const empty = createModelCatalog({
      schemaVersion: 'battlebit.model-baked-bundle/v1',
      generator: 'test',
      models: {},
    });
    expect(empty.get('character')).toBeNull();
    expect(empty.errors).toEqual([]);

    const { character } = validateBakedBundle(bakedBundleRaw).models;
    const corrupt = clone(character) as unknown as Record<string, unknown>;
    corrupt.positions = [1, 2, 3];
    const partial = createModelCatalog({
      schemaVersion: 'battlebit.model-baked-bundle/v1',
      generator: 'test',
      models: { character: corrupt },
    });
    expect(partial.get('character')).toBeNull();
    expect(partial.errors.some((message) => message.includes('positions'))).toBe(true);
    expect(() => validateBakedModel(corrupt)).toThrow(ModelValidationError);
  });

  it('rebakes a replaced fixture JSON model into changed geometry/material data', () => {
    const original = validateModelDocument(syntheticCharacterRaw);
    const replacement = clone(syntheticCharacterRaw) as unknown as ModelDocument;
    replacement.meshes[0].positions = replacement.meshes[0].positions.map((p) => [
      p[0] + 2,
      p[1],
      p[2],
    ]);
    replacement.materials[0].baseColorFactor = [0.9, 0.1, 0.2, 1];
    replacement.meshes[0].indices = [...replacement.meshes[0].indices].reverse();
    const validated = validateModelDocument(replacement);
    const originalBaked = bakeModel(original);
    const replacementBaked = bakeModel(validated);
    expect(replacementBaked.positions[0]).toBeCloseTo(originalBaked.positions[0] + 2, 5);
    expect(replacementBaked.material.baseColorFactor).toEqual([0.9, 0.1, 0.2, 1]);
    expect(replacementBaked.indices).not.toEqual(originalBaked.indices);
  });
});
