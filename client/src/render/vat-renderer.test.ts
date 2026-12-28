import * as THREE from 'three';
import syntheticCharacterRaw from '../../../shared/models/examples/synthetic_character.json';
import { EntitiesRenderer, ENTITY_ANIM_VEHICLE } from './entities-renderer';
import type { RenderEntity } from './interpolation';
import { createModelCatalog } from '../models/catalog';
import { validateModelDocument } from '../models/validate';
import { bakeModel, instanceTimeOffset } from '../models/vat-baker';
import { evaluateRenderBudget } from './benchmark';
import { BenchmarkScenario } from './benchmark';
import type { BakedBundle, ModelDocument } from '../models/types';

function entity(
  id: number,
  x: number,
  team: number,
  options: { anim?: number; vx?: number; z?: number } = {},
): RenderEntity {
  return {
    id,
    pos: { x, y: 0, z: options.z ?? -id },
    yaw: 0.5,
    pitch: 0,
    vel: { x: options.vx ?? 0, y: 0, z: 0 },
    team,
    health: 100,
    armor: 0,
    anim: options.anim ?? 0,
    flags: 1,
  };
}

function instanceAttr(
  geometry: THREE.BufferGeometry,
  name: string,
): THREE.InstancedBufferAttribute {
  const attr = geometry.getAttribute(name);
  expect(attr).toBeInstanceOf(THREE.InstancedBufferAttribute);
  return attr as THREE.InstancedBufferAttribute;
}

describe('data-driven VAT instanced entities renderer', () => {
  it('builds character/vehicle geometry and VAT material from baked JSON models', () => {
    const renderer = new EntitiesRenderer();
    try {
      const stats = renderer.getStats();
      expect(stats.characterModel).toBe('synthetic_character');
      expect(stats.vehicleModel).toBe('synthetic_vehicle');
      expect(stats.characterFallback).toBe(false);
      expect(stats.vehicleFallback).toBe(false);
      expect(stats.characterVatHeight).toBe(42);
      expect(stats.vehicleVatHeight).toBe(21);
      expect(renderer.modelErrors).toEqual([]);

      expect(renderer.characterGeometry.getAttribute('position').count).toBe(16);
      expect(renderer.characterGeometry.getIndex()?.count).toBe(36);
      expect(renderer.characterGeometry.getAttribute('aSkinIndex').itemSize).toBe(4);
      expect(renderer.characterGeometry.getAttribute('aSkinWeight').itemSize).toBe(4);
      expect(renderer.characterGeometry.getAttribute('aAnimState')).toBeInstanceOf(
        THREE.InstancedBufferAttribute,
      );
      expect(renderer.characterGeometry.getAttribute('aTimeOffset')).toBeInstanceOf(
        THREE.InstancedBufferAttribute,
      );
      expect(renderer.characterMaterial).toBeInstanceOf(THREE.ShaderMaterial);
      const material = renderer.characterMaterial as THREE.ShaderMaterial;
      expect(material.uniforms.uVatTexture.value).toBeInstanceOf(THREE.DataTexture);
      expect(material.uniforms.uBaseColor.value.toArray()).toEqual([0.45, 0.5, 0.4]);

      expect(renderer.vehicleGeometry.getAttribute('position').count).toBe(8);
      expect(renderer.vehicleGeometry.getIndex()?.count).toBe(18);
      expect(renderer.vehicleMaterial).toBeInstanceOf(THREE.ShaderMaterial);
      const vehicleMaterial = renderer.vehicleMaterial as THREE.ShaderMaterial;
      expect(vehicleMaterial.uniforms.uBaseColor.value.toArray()).toEqual([0.38, 0.42, 0.35]);
    } finally {
      renderer.dispose();
    }
  });

  it('renders 256 characters in one InstancedMesh batch within the render budget', () => {
    const renderer = new EntitiesRenderer();
    try {
      const entities = Array.from({ length: 256 }, (_, i) =>
        entity(i + 1, i * 0.5, i % 2 === 0 ? 1 : 2),
      );
      renderer.update(entities, { elapsedSeconds: 2.5 });
      expect(renderer.characterMesh.count).toBe(256);
      expect(renderer.characterMesh.visible).toBe(true);
      expect(renderer.vehicleMesh.visible).toBe(false);
      const stats = renderer.getStats();
      expect(stats.characterBatches).toBe(1);
      expect(stats.drawCalls).toBe(1);
      expect(stats.characters).toBe(256);
      expect(stats.triangles).toBe(256 * 12);
      const budget = evaluateRenderBudget({
        drawCalls: stats.drawCalls,
        triangles: stats.triangles,
        postProcessMs: 0,
      });
      expect(budget.withinBudget).toBe(true);
      expect(stats.drawCalls).toBeLessThan(400);
      expect(stats.triangles).toBeLessThan(600_000);
    } finally {
      renderer.dispose();
    }
  });

  it('renders 240 characters + 16 vehicles in 2 draw calls within budget', () => {
    const renderer = new EntitiesRenderer();
    try {
      const scenario = new BenchmarkScenario({ entities: 256, seed: 1337 });
      expect(scenario.characters).toBe(240);
      expect(scenario.vehicles).toBe(16);
      const sample = scenario.sample(1234);
      renderer.update(sample, { elapsedSeconds: 1.234 });
      const stats = renderer.getStats();
      expect(stats.characters).toBe(240);
      expect(stats.vehicles).toBe(16);
      expect(stats.drawCalls).toBe(2);
      expect(stats.triangles).toBe(240 * 12 + 16 * 6);
      const budget = evaluateRenderBudget({
        drawCalls: stats.drawCalls,
        triangles: stats.triangles,
        postProcessMs: 0,
      });
      expect(budget.withinBudget).toBe(true);
      const material = renderer.characterMaterial as THREE.ShaderMaterial;
      expect(material.uniforms.uTime.value).toBeCloseTo(1.234, 5);
    } finally {
      renderer.dispose();
    }
  });

  it('writes per-instance animation state and time offset attributes and updates time uniform', () => {
    const renderer = new EntitiesRenderer();
    try {
      const entities = [
        entity(1, 0, 1, { anim: 0, vx: 0 }), // idle
        entity(2, 2, 2, { anim: 0, vx: 3 }), // moving -> run
        entity(3, 4, 1, { anim: 1, vx: 0 }), // explicit run state
      ];
      renderer.update(entities, { elapsedSeconds: 1 });
      const anim = instanceAttr(renderer.characterGeometry, 'aAnimState');
      const time = instanceAttr(renderer.characterGeometry, 'aTimeOffset');
      expect(anim.getX(0)).toBe(0);
      expect(anim.getX(1)).toBe(1);
      expect(anim.getX(2)).toBe(1);
      expect(time.getX(0)).toBeCloseTo(instanceTimeOffset(1), 6);
      expect(time.getX(1)).toBeCloseTo(instanceTimeOffset(2), 6);
      expect(time.getX(2)).toBeCloseTo(instanceTimeOffset(3), 6);
      expect(time.getX(0)).not.toBeCloseTo(time.getX(1), 4);
      expect(anim.version).toBeGreaterThan(0);
      expect(time.version).toBeGreaterThan(0);
      const material = renderer.characterMaterial as THREE.ShaderMaterial;
      expect(material.uniforms.uTime.value).toBe(1);

      // State changes update the instance attribute on the next snapshot.
      renderer.update([entity(1, 0, 1, { anim: 1, vx: 0 })]);
      expect(anim.getX(0)).toBe(1);
      expect(material.uniforms.uTime.value).toBe(0);

      // Vehicles use their own VAT model and animation attributes.
      renderer.update([entity(9, 0, 2, { anim: ENTITY_ANIM_VEHICLE })]);
      const vehicleAnim = instanceAttr(renderer.vehicleGeometry, 'aAnimState');
      const vehicleTime = instanceAttr(renderer.vehicleGeometry, 'aTimeOffset');
      expect(vehicleAnim.getX(0)).toBe(0);
      expect(vehicleTime.getX(0)).toBeCloseTo(instanceTimeOffset(9), 6);
    } finally {
      renderer.dispose();
    }
  });

  it('falls back to procedural placeholders when models are missing or corrupt', () => {
    const missingCatalog = createModelCatalog({
      schemaVersion: 'battlebit.model-baked-bundle/v1',
      generator: 'test',
      models: {},
    });
    const renderer = new EntitiesRenderer({ catalog: missingCatalog });
    try {
      expect(renderer.characterFallback).toBe(true);
      expect(renderer.vehicleFallback).toBe(true);
      expect(renderer.characterMaterial).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect(renderer.modelErrors.length).toBeGreaterThanOrEqual(2);
      const entities = Array.from({ length: 256 }, (_, i) => entity(i + 1, i, 1));
      renderer.update(entities, { elapsedSeconds: 1 });
      const stats = renderer.getStats();
      expect(stats.characters).toBe(256);
      expect(stats.drawCalls).toBe(1);
      expect(stats.triangles).toBeGreaterThan(0);
      expect(stats.triangles).toBeLessThan(600_000);
      expect(renderer.characterGeometry.getAttribute('position').count).toBeGreaterThan(0);
      expect(renderer.characterGeometry.getAttribute('aAnimState')).toBeInstanceOf(
        THREE.InstancedBufferAttribute,
      );
    } finally {
      renderer.dispose();
    }
  });

  it('uses replacement fixture geometry and material instead of hardcoded meshes', () => {
    const replacement = JSON.parse(JSON.stringify(syntheticCharacterRaw)) as ModelDocument;
    replacement.meshes[0].positions = replacement.meshes[0].positions.map((p) => [
      p[0] + 1.5,
      p[1],
      p[2],
    ]);
    replacement.materials[0].baseColorFactor = [0.2, 0.8, 0.3, 1];
    replacement.materials[0].name = 'mat_replaced';
    const baked = bakeModel(validateModelDocument(replacement), {
      source: {
        registryKey: 'character',
        manifest: 'examples/replaced.manifest.json',
        model: 'examples/replaced.json',
        modelSha256: 'a'.repeat(64),
      },
    });
    const bundle: BakedBundle = {
      schemaVersion: 'battlebit.model-baked-bundle/v1',
      generator: 'test',
      models: { character: baked },
    };
    const renderer = new EntitiesRenderer({ catalog: createModelCatalog(bundle) });
    try {
      expect(renderer.characterFallback).toBe(false);
      const position = renderer.characterGeometry.getAttribute('position');
      expect(position.getX(0)).toBeCloseTo(-0.525 + 1.5, 5);
      const material = renderer.characterMaterial as THREE.ShaderMaterial;
      expect(material.uniforms.uBaseColor.value.toArray()).toEqual([0.2, 0.8, 0.3]);
      expect(material.userData.modelMaterial.name).toBe('mat_replaced');
      expect(renderer.getModelInfo().characters.name).toBe('synthetic_character');
    } finally {
      renderer.dispose();
    }
  });
});
