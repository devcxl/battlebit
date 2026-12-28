import { loadReconClientConfig, reconClassAllowed, reconReasonLabel } from './config';

describe('T26 recon client config', () => {
  it('loads shared recon.json design parameters', () => {
    const cfg = loadReconClientConfig();
    expect(cfg.classes.air_drone).toContain('recon');
    expect(cfg.airDrone.id).toBe('air_drone');
    expect(cfg.airDrone.gadgetId).toBe('air_drone');
    expect(cfg.airDrone.maxActivePerPlayer).toBeGreaterThanOrEqual(1);
    expect(cfg.airDrone.scanRadius).toBeGreaterThan(0);
    expect(cfg.airDrone.detonateRadius).toBeGreaterThan(0);
    expect(cfg.markerBonus.ttlMultiplier).toBeGreaterThan(1);
    expect(cfg.markerBonus.cooldownMultiplier).toBeLessThan(1);
    expect(cfg.markerBonus.maxPerPlayer).toBeGreaterThan(4);
    expect(cfg.markerBonus.rangeMultiplier).toBeGreaterThan(1);
  });

  it('checks class permissions and translates denial reasons', () => {
    expect(reconClassAllowed('Recon', ['recon'])).toBe(true);
    expect(reconClassAllowed('assault', ['recon'])).toBe(false);
    expect(reconReasonLabel('invalid_equipment')).toContain('侦察兵');
    expect(reconReasonLabel('cooldown')).toContain('冷却');
    expect(reconReasonLabel('limit_reached')).toContain('1 架');
    expect(reconReasonLabel('no_drone')).toContain('没有');
  });
});
