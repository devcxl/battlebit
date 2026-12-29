import { ParticlePool } from './particle-pool';

describe('ParticlePool', () => {
  it('preallocates capacity and reuses slots without runtime object allocations', () => {
    const pool = new ParticlePool({ capacity: 16, lifetimeSeconds: 0.2 });
    expect(pool.mesh.count).toBe(0);
    expect(pool.mesh.visible).toBe(false);

    pool.burst(10, { x: 0, y: 1, z: 0 });
    pool.update(0.016);
    expect(pool.getStats().active).toBe(10);
    expect(pool.getStats().allocated).toBe(10);
    expect(pool.mesh.count).toBe(10);
    expect(pool.mesh.visible).toBe(true);

    // 溢出环形复用，峰值不超过容量。
    pool.burst(20, { x: 0, y: 1, z: 0 });
    pool.update(0.016);
    const stats = pool.getStats();
    expect(stats.active).toBeLessThanOrEqual(16);
    expect(stats.peakActive).toBeLessThanOrEqual(16);
    expect(stats.reused).toBeGreaterThan(0);
    expect(stats.runtimeObjectAllocations).toBe(0);
    expect(stats.capacity).toBe(16);

    // 生命周期结束后自动回收并隐藏。
    pool.update(1.0);
    expect(pool.getStats().active).toBe(0);
    expect(pool.mesh.visible).toBe(false);
    pool.dispose();
  });

  it('supports deterministic stress mode that sustains target active count', () => {
    const pool = new ParticlePool({ capacity: 32, lifetimeSeconds: 0.5 });
    pool.setStress(true, { origin: { x: 3, y: 4, z: 5 }, count: 24 });
    expect(pool.isStress).toBe(true);
    for (let i = 0; i < 10; i += 1) pool.update(0.05);
    expect(pool.getStats().active).toBeGreaterThanOrEqual(24);
    expect(pool.getStats().active).toBeLessThanOrEqual(32);
    expect(pool.getStats().runtimeObjectAllocations).toBe(0);
    expect(pool.getActiveTriangleCount()).toBe(pool.getStats().active * 12);

    pool.setStress(false);
    pool.update(1.5);
    expect(pool.getStats().active).toBe(0);
    pool.dispose();
  });

  it('clears stress state and releases GPU resources on dispose', () => {
    const pool = new ParticlePool({ capacity: 8 });
    const events: string[] = [];
    pool.geometry.addEventListener('dispose', () => events.push('geometry'));
    pool.material.addEventListener('dispose', () => events.push('material'));
    pool.setStress(true, { count: 8 });
    pool.update(0.016);
    expect(pool.isStress).toBe(true);
    expect(pool.getStats().active).toBe(8);
    pool.clear();
    expect(pool.isStress).toBe(false);
    expect(pool.getStats().active).toBe(0);
    expect(pool.mesh.visible).toBe(false);
    pool.dispose();
    expect(events).toContain('geometry');
    expect(events).toContain('material');
  });
});
