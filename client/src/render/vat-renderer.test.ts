import * as THREE from 'three';
import syntheticCharacterRaw from '../../../shared/models/examples/synthetic_character.json';
import bakedBundleRaw from '../../../shared/models/baked/models.baked.json';
import { EntitiesRenderer, ENTITY_ANIM_VEHICLE } from './entities-renderer';
import type { RenderEntity } from './interpolation';
import { createModelCatalog } from '../models/catalog';
import { getDefaultModelCatalog } from '../models/default-catalog';
import { validateBakedBundle, validateModelDocument } from '../models/validate';
import { bakeModel, instanceTimeOffset } from '../models/vat-baker';
import { evaluateRenderBudget, BenchmarkScenario } from './benchmark';
import { CHARACTER_CLASS_IDS } from '../models/mappings';
import { estimateStress256 } from '../models/report';
import type { BakedBundle, ModelDocument } from '../models/types';

function entity(
  id: number,
  x: number,
  team: number,
  options: {
    anim?: number;
    vx?: number;
    z?: number;
    classId?: string;
    vehicleType?: string;
    weaponId?: string;
    health?: number;
    flags?: number;
  } = {},
): RenderEntity {
  const out: RenderEntity = {
    id,
    pos: { x, y: 0, z: options.z ?? -id },
    yaw: 0.5,
    pitch: 0,
    vel: { x: options.vx ?? 0, y: 0, z: 0 },
    team,
    health: options.health ?? 100,
    armor: 0,
    anim: options.anim ?? 0,
    flags: options.flags ?? 1,
  };
  if (options.classId !== undefined) out.classId = options.classId;
  if (options.vehicleType !== undefined) out.vehicleType = options.vehicleType;
  if (options.weaponId !== undefined) out.weaponId = options.weaponId;
  return out;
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
    const catalog = getDefaultModelCatalog();
    const assault = catalog.get('character:assault');
    const apc = catalog.get('vehicle:apc');
    expect(assault).toBeTruthy();
    expect(apc).toBeTruthy();
    const renderer = new EntitiesRenderer();
    try {
      const stats = renderer.getStats();
      expect(stats.characterModel).toBe('assault');
      expect(stats.vehicleModel).toBe('apc');
      expect(stats.characterFallback).toBe(false);
      expect(stats.vehicleFallback).toBe(false);
      expect(stats.characterVatHeight).toBe(assault!.vat.height);
      expect(stats.vehicleVatHeight).toBe(apc!.vat.height);
      expect(renderer.modelErrors).toEqual([]);

      expect(renderer.characterGeometry.getAttribute('position').count).toBe(
        assault!.vertexCount,
      );
      expect(renderer.characterGeometry.getIndex()?.count).toBe(
        assault!.triangleCount * 3,
      );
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
      expect(material.uniforms.uBaseColor.value.toArray()).toEqual(
        assault!.material.baseColorFactor.slice(0, 3),
      );
      // Partitioned models expose per-vertex colors + team tint mask to the VAT shader.
      const partColor = renderer.characterGeometry.getAttribute('aPartColor');
      expect(partColor).toBeDefined();
      expect(partColor.itemSize).toBe(4);
      expect(partColor.count).toBe(assault!.vertexCount);
      expect(material.defines.USE_PART_COLOR).toBeDefined();
      expect(material.userData.partitioned).toBe(true);
      let teamTinted = 0;
      for (let i = 0; i < partColor.count; i += 1) {
        if (partColor.getW(i) > 0.5) teamTinted += 1;
      }
      expect(teamTinted).toBeGreaterThan(0);
      expect(teamTinted).toBeLessThan(partColor.count);

      expect(renderer.vehicleGeometry.getAttribute('position').count).toBe(
        apc!.vertexCount,
      );
      expect(renderer.vehicleGeometry.getIndex()?.count).toBe(apc!.triangleCount * 3);
      expect(renderer.vehicleMaterial).toBeInstanceOf(THREE.ShaderMaterial);
      const vehicleMaterial = renderer.vehicleMaterial as THREE.ShaderMaterial;
      expect(vehicleMaterial.uniforms.uBaseColor.value.toArray()).toEqual(
        apc!.material.baseColorFactor.slice(0, 3),
      );

      const info = renderer.getModelInfo();
      expect(Object.keys(info.characterLayers)).toEqual([...CHARACTER_CLASS_IDS]);
      expect(Object.keys(info.vehicleLayers).sort()).toEqual(['apc', 'helicopter', 'truck']);
      for (const layer of Object.values(info.characterLayers)) {
        expect(layer.fallback).toBe(false);
        expect(layer.animations).toEqual(['idle', 'run', 'fire', 'hit', 'downed', 'death']);
      }
      for (const layer of Object.values(info.vehicleLayers)) {
        expect(layer.fallback).toBe(false);
        expect(layer.animations).toEqual(['idle', 'run']);
      }
    } finally {
      renderer.dispose();
    }
  });

  it('renders 256 characters across the 5 class batches within the render budget', () => {
    const renderer = new EntitiesRenderer({ thirdPersonWeapons: false });
    try {
      const entities = Array.from({ length: 256 }, (_, i) =>
        entity(i + 1, i * 0.5, i % 2 === 0 ? 1 : 2, {
          classId: CHARACTER_CLASS_IDS[i % CHARACTER_CLASS_IDS.length],
        }),
      );
      renderer.update(entities, { elapsedSeconds: 2.5 });
      const stats = renderer.getStats();
      expect(stats.characters).toBe(256);
      expect(stats.characterBatches).toBe(5);
      expect(stats.drawCalls).toBe(5);
      expect(stats.vehicleBatches).toBe(0);
      expect(stats.triangles).toBeGreaterThan(0);
      expect(stats.triangles).toBeLessThan(600_000);
      const budget = evaluateRenderBudget({
        drawCalls: stats.drawCalls,
        triangles: stats.triangles,
        postProcessMs: 0,
      });
      expect(budget.withinBudget).toBe(true);
    } finally {
      renderer.dispose();
    }
  });

  it('renders 240 characters + 16 vehicles + 240 third-person weapons within budget', () => {
    const renderer = new EntitiesRenderer();
    const bundle = validateBakedBundle(bakedBundleRaw);
    try {
      const scenario = new BenchmarkScenario({ entities: 256, seed: 1337 });
      expect(scenario.characters).toBe(240);
      expect(scenario.vehicles).toBe(16);
      const sample = scenario.sample(1234);
      renderer.update(sample, { elapsedSeconds: 1.234 });
      const stats = renderer.getStats();
      expect(stats.characters).toBe(240);
      expect(stats.vehicles).toBe(16);
      expect(stats.weapons).toBe(240);
      expect(stats.characterBatches).toBe(5);
      expect(stats.vehicleBatches).toBe(3);
      expect(stats.weaponBatches).toBe(47);
      expect(stats.drawCalls).toBe(55);
      const stress = estimateStress256(bundle);
      expect(stats.triangles).toBe(stress.totalEntityTriangles);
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
    const renderer = new EntitiesRenderer({ thirdPersonWeapons: false });
    try {
      const entities = [
        entity(1, 0, 1, { anim: 0, vx: 0, classId: 'assault' }), // idle
        entity(2, 2, 2, { anim: 0, vx: 3, classId: 'assault' }), // moving -> run
        entity(3, 4, 1, { anim: 1, vx: 0, classId: 'assault' }), // explicit run state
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
      renderer.update([entity(1, 0, 1, { anim: 1, vx: 0, classId: 'assault' })]);
      expect(anim.getX(0)).toBe(1);
      expect(material.uniforms.uTime.value).toBe(0);

      // Vehicles use their own VAT model and animation attributes.
      renderer.update([entity(9, 0, 2, { anim: ENTITY_ANIM_VEHICLE, vehicleType: 'apc' })]);
      const vehicleAnim = instanceAttr(renderer.vehicleGeometry, 'aAnimState');
      const vehicleTime = instanceAttr(renderer.vehicleGeometry, 'aTimeOffset');
      expect(vehicleAnim.getX(0)).toBe(0);
      expect(vehicleTime.getX(0)).toBeCloseTo(instanceTimeOffset(9), 6);
    } finally {
      renderer.dispose();
    }
  });

  it('maps tactical character fire/hit/downed/death states and hides dropped weapons', () => {
    const renderer = new EntitiesRenderer();
    try {
      const base = [
        entity(1, 0, 1, { anim: 0, classId: 'assault', weaponId: 'm4a1' }),
        entity(2, 2, 2, { anim: 2, classId: 'assault', weaponId: 'm4a1' }),
        entity(3, 4, 1, { anim: 3, classId: 'assault', weaponId: 'm4a1' }),
        entity(4, 6, 2, { anim: 0, classId: 'assault', weaponId: 'm4a1', flags: 1 << 7 }),
        entity(5, 8, 1, { anim: 0, classId: 'assault', weaponId: 'm4a1', flags: 1 << 2 }),
        entity(6, 10, 2, { anim: 0, classId: 'assault', weaponId: 'm4a1', health: 0 }),
      ];
      renderer.update(base, { elapsedSeconds: 1 });
      const anim = instanceAttr(renderer.characterGeometry, 'aAnimState');
      expect(Array.from({ length: 6 }, (_, i) => anim.getX(i))).toEqual([0, 2, 3, 4, 5, 5]);
      // Only the three upright characters keep a held third-person weapon.
      expect(renderer.getStats().weapons).toBe(3);

      // Health drop triggers a short hit flinch, then returns to idle.
      renderer.update([entity(1, 0, 1, { anim: 0, classId: 'assault', health: 70 })], {
        elapsedSeconds: 2,
      });
      expect(anim.getX(0)).toBe(3);
      renderer.update([entity(1, 0, 1, { anim: 0, classId: 'assault', health: 70 })], {
        elapsedSeconds: 3,
      });
      expect(anim.getX(0)).toBe(0);

      // Debug override forces one pose across all characters.
      renderer.setCharacterAnimOverride(4);
      renderer.update([entity(1, 0, 1, { anim: 0, classId: 'assault', weaponId: 'm4a1' })], {
        elapsedSeconds: 4,
      });
      expect(anim.getX(0)).toBe(4);
      expect(renderer.getStats().weapons).toBe(0);
      renderer.setCharacterAnimOverride(null);
    } finally {
      renderer.dispose();
    }
  });

  it('consumes server-driven character anim values and recovers after respawn', () => {
    const renderer = new EntitiesRenderer();
    try {
      const live = [
        entity(1, 0, 1, { anim: 0, classId: 'assault', weaponId: 'm4a1' }), // server idle
        entity(2, 2, 2, { anim: 1, classId: 'assault', weaponId: 'm4a1' }), // server run (no vel)
        entity(3, 4, 1, { anim: 2, classId: 'assault', weaponId: 'm4a1' }), // server fire
        entity(4, 6, 2, { anim: 3, classId: 'assault', weaponId: 'm4a1' }), // server hit
      ];
      renderer.update(live, { elapsedSeconds: 1 });
      const anim = instanceAttr(renderer.characterGeometry, 'aAnimState');
      expect(Array.from({ length: 4 }, (_, i) => anim.getX(i))).toEqual([0, 1, 2, 3]);
      // Upright states keep the third-person weapon (fire drives recoil pose).
      expect(renderer.getStats().weapons).toBe(4);

      // Downed/death arrive purely from server anim bits, even without flags/health.
      renderer.update(
        [
          entity(5, 8, 1, { anim: 4, classId: 'assault', weaponId: 'm4a1' }),
          entity(6, 10, 2, { anim: 5, classId: 'assault', weaponId: 'm4a1' }),
        ],
        { elapsedSeconds: 2 },
      );
      expect([anim.getX(0), anim.getX(1)]).toEqual([4, 5]);
      expect(renderer.getStats().weapons).toBe(0);

      // Respawn resets the server anim back to idle (weapon restored).
      renderer.update([entity(6, 10, 2, { anim: 0, classId: 'assault', weaponId: 'm4a1' })], {
        elapsedSeconds: 3,
      });
      expect(anim.getX(0)).toBe(0);
      expect(renderer.getStats().weapons).toBe(1);
    } finally {
      renderer.dispose();
    }
  });

  it('drives third-person weapon recoil pose from server fire anim', () => {
    const renderer = new EntitiesRenderer();
    try {
      const idle = entity(1, 0, 1, { anim: 0, classId: 'assault', weaponId: 'm4a1' });
      renderer.update([idle], { elapsedSeconds: 1 });
      const weaponMesh = renderer.group.children.find(
        (child) => child.visible && child !== renderer.characterMesh,
      ) as THREE.InstancedMesh | undefined;
      expect(weaponMesh).toBeInstanceOf(THREE.InstancedMesh);
      const idleMatrix = new THREE.Matrix4();
      weaponMesh!.getMatrixAt(0, idleMatrix);
      const idlePos = new THREE.Vector3().setFromMatrixPosition(idleMatrix);
      const idleQuat = new THREE.Quaternion().setFromRotationMatrix(idleMatrix);

      renderer.update([entity(1, 0, 1, { anim: 2, classId: 'assault', weaponId: 'm4a1' })], {
        elapsedSeconds: 2,
      });
      const fireMatrix = new THREE.Matrix4();
      weaponMesh!.getMatrixAt(0, fireMatrix);
      const firePos = new THREE.Vector3().setFromMatrixPosition(fireMatrix);
      const fireQuat = new THREE.Quaternion().setFromRotationMatrix(fireMatrix);
      const forwardX = -Math.sin(idle.yaw);
      const forwardZ = -Math.cos(idle.yaw);
      const recoilBack = (firePos.x - idlePos.x) * forwardX + (firePos.z - idlePos.z) * forwardZ;
      expect(recoilBack).toBeCloseTo(-0.035, 5);
      expect(firePos.y).toBeCloseTo(idlePos.y + 0.012, 5);
      expect(idleQuat.angleTo(fireQuat)).toBeGreaterThan(0.05);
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
    const renderer = new EntitiesRenderer({
      catalog: missingCatalog,
      thirdPersonWeapons: false,
    });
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

    // Corrupt partial inventory (one class invalid) keeps fallback for that layer only.
    const { character, vehicle, weapon } = validateBakedBundle(bakedBundleRaw).models;
    const corrupt = JSON.parse(JSON.stringify(character)) as Record<string, unknown>;
    corrupt.positions = [1, 2, 3];
    const partialCatalog = createModelCatalog({
      schemaVersion: 'battlebit.model-baked-bundle/v1',
      generator: 'test',
      models: { 'character:assault': corrupt, vehicle, weapon },
    });
    const partial = new EntitiesRenderer({ catalog: partialCatalog, thirdPersonWeapons: false });
    try {
      expect(partial.getModelInfo().characterLayers.generic.fallback).toBe(true);
      expect(partial.modelErrors.some((m) => m.includes('character:assault'))).toBe(true);
      partial.update([entity(1, 0, 1, { classId: 'assault' })]);
      expect(partial.getStats().characters).toBe(1);
    } finally {
      partial.dispose();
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
      expect(position.getX(0)).toBeCloseTo(0.98, 5); // positions quantized to 1cm in baked VAT bundles
      const material = renderer.characterMaterial as THREE.ShaderMaterial;
      expect(material.uniforms.uBaseColor.value.toArray()).toEqual([0.2, 0.8, 0.3]);
      expect(material.userData.modelMaterial.name).toBe('mat_replaced');
      expect(renderer.getModelInfo().characters.name).toBe('synthetic_character');
    } finally {
      renderer.dispose();
    }
  });
});
