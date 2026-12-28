import {
  attachmentLabel,
  computeEffectiveWeapon,
  formatAttachmentSelection,
  getAttachmentSlots,
  getAttachmentsData,
  legalAttachmentsForWeapon,
  parseAttachmentSelection,
  selectionIdsForWeaponSlot,
  validateAttachmentsForWeapon,
} from './attachments';
import { getWeaponById, getWeaponsData } from './weapons';
import { CLASS_IDS, getClassDefinition, weaponsForClass, validateLoadout } from '../classes/loadout';

describe('T18 weapons table and attachments', () => {
  it('exposes all 47 official weapons across the nine categories with no unlock fields', () => {
    const data = getWeaponsData();
    const official = data.weapons.filter((w) => w.numericId >= 100);
    expect(official).toHaveLength(47);
    expect(data.officialWeaponCount).toBe(47);
    expect(data.unlocks.enabled).toBe(false);
    expect(data.unlocks.allDefaultUnlocked).toBe(true);
    const categories = new Set(official.map((w) => w.category));
    expect([...categories].sort()).toEqual(
      ['ar', 'carbine', 'dmr', 'lmg', 'lsg', 'pdw', 'pistol', 'sniper', 'smg'].sort(),
    );
    // Every official weapon is reachable through a legal class pool without unlock state.
    const selectable = new Set<string>();
    for (const id of CLASS_IDS) {
      const def = getClassDefinition(id)!;
      for (const w of weaponsForClass(def, 'primary')) selectable.add(w.id);
      for (const w of weaponsForClass(def, 'secondary')) selectable.add(w.id);
    }
    for (const w of official) {
      expect(selectable.has(w.id)).toBe(true);
      expect((w as unknown as Record<string, unknown>).unlockLevel).toBeUndefined();
    }
    // Headshot / gravity facts baseline rules.
    for (const w of official) {
      if (w.category === 'smg') expect(w.headshotMultiplier).toBe(1.2);
      if (w.category === 'pistol' && !w.largeCaliber) expect(w.headshotMultiplier).toBe(1.2);
      if (w.category === 'pistol' && w.largeCaliber) expect(w.headshotMultiplier).toBe(1.5);
      if (w.category === 'sniper') expect(w.headshotMultiplier).toBe(1.9);
      if (w.category === 'sniper' || w.category === 'dmr') expect(w.gravity).toBeGreaterThan(0);
      else expect(w.gravity).toBe(0);
    }
  });

  it('defines all attachment slots and default-unlocked attachments with valid modifiers', () => {
    const data = getAttachmentsData();
    expect(data.unlocks.allDefaultUnlocked).toBe(true);
    const slots = getAttachmentSlots().map((s) => s.id);
    for (const required of ['optic', 'muzzle', 'underbarrel', 'magazine', 'stock', 'grip', 'laser']) {
      expect(slots).toContain(required);
    }
    expect(data.attachments.length).toBeGreaterThanOrEqual(20);
    for (const a of data.attachments) {
      expect(a.source.length).toBeGreaterThan(0);
      expect(a.modifiers.length).toBeGreaterThan(0);
      for (const m of a.modifiers) {
        expect(['add', 'mul']).toContain(m.op);
        if (m.op === 'mul') expect(m.value).toBeGreaterThan(0);
      }
      expect((a as unknown as Record<string, unknown>).unlockLevel).toBeUndefined();
    }
  });

  it('filters legal attachments by weapon category and validates selections', () => {
    const m4a1 = getWeaponById('m4a1')!;
    const m9 = getWeaponById('m9')!;
    expect(legalAttachmentsForWeapon(m4a1, 'optic').map((a) => a.id)).toContain('red_dot');
    expect(legalAttachmentsForWeapon(m4a1, 'muzzle').map((a) => a.id)).toContain('suppressor');
    expect(legalAttachmentsForWeapon(m4a1, 'optic').map((a) => a.id)).not.toContain('sniper_scope');
    expect(legalAttachmentsForWeapon(m9, 'underbarrel')).toEqual([]);
    expect(legalAttachmentsForWeapon(m9, 'laser').map((a) => a.id)).toContain('laser_sight');

    expect(validateAttachmentsForWeapon(m4a1, ['red_dot', 'suppressor']).ok).toBe(true);
    expect(validateAttachmentsForWeapon(m4a1, ['missing'])).toMatchObject({
      ok: false,
      reason: 'unknown_attachment',
    });
    expect(validateAttachmentsForWeapon(m4a1, ['red_dot', 'holo_sight'])).toMatchObject({
      ok: false,
      reason: 'duplicate_attachment_slot',
    });
    expect(validateAttachmentsForWeapon(m4a1, ['sniper_scope'])).toMatchObject({
      ok: false,
      reason: 'attachment_not_compatible',
    });
    expect(validateAttachmentsForWeapon(m9, ['vertical_grip'])).toMatchObject({
      ok: false,
      reason: 'attachment_not_compatible',
    });
  });

  it('computes effective weapon parameters matching the server modifier model', () => {
    const m4a1 = getWeaponById('m4a1')!;
    const baseDamage = m4a1.damage;
    const eff = computeEffectiveWeapon(m4a1, ['red_dot', 'heavy_barrel', 'extended_mag']);
    expect(eff.damage).toBeCloseTo(baseDamage * 1.08, 9);
    expect(eff.fireRate).toBeCloseTo(m4a1.fireRate * 0.93, 9);
    expect(eff.magazineSize).toBe(40);
    expect(eff.reserveAmmo).toBe(140);
    expect(eff.reloadTime).toBeCloseTo(m4a1.reloadTime * 1.08, 9);
    expect(eff.adsTime).toBeCloseTo(m4a1.adsTime * 1.02 * 1.08, 9);
    expect(eff.spread.ads).toBeCloseTo(m4a1.spread.ads * 0.95, 9);
    const suppressed = computeEffectiveWeapon(m4a1, ['suppressor']);
    expect(suppressed.muzzleVelocity).toBeCloseTo(m4a1.muzzleVelocity * 0.9, 9);
    expect(suppressed.soundSpread).toBeCloseTo(m4a1.soundSpread * 0.65, 9);
    expect(suppressed.recoil.pitch).toBeCloseTo(m4a1.recoil.pitch * 0.95, 9);
    // Base data must remain untouched (effective copy).
    expect(m4a1.damage).toBe(baseDamage);
    expect(m4a1.magazineSize).toBe(30);
    expect(() => computeEffectiveWeapon(m4a1, ['red_dot', 'holo_sight'])).toThrow();
  });

  it('parses/formats canonical selection strings and matches client/server validation', () => {
    const parsed = parseAttachmentSelection('secondary=laser_sight, primary=red_dot, primary=suppressor');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.entries).toHaveLength(3);
    }
    expect(formatAttachmentSelection(['red_dot', 'suppressor'], ['laser_sight'])).toBe(
      'primary=red_dot,primary=suppressor,secondary=laser_sight',
    );
    expect(selectionIdsForWeaponSlot('primary=red_dot,secondary=laser_sight', 'secondary')).toEqual([
      'laser_sight',
    ]);
    expect(parseAttachmentSelection('primary')).toMatchObject({ ok: false });
    expect(parseAttachmentSelection('tertiary=red_dot')).toMatchObject({ ok: false });
    expect(attachmentLabel('red_dot')).toBe('Red Dot');

    const legal = validateLoadout({
      classId: 'assault',
      primary: 'm4a1',
      secondary: 'm9',
      gadget: 'sledge_hammer',
      armor: 'heavy',
      attachments: 'secondary=laser_sight, primary=red_dot, primary=extended_mag',
    });
    expect(legal.ok).toBe(true);
    if (legal.ok) {
      expect(legal.loadout.attachments).toBe(
        'primary=extended_mag,primary=red_dot,secondary=laser_sight',
      );
    }
    const cases: Array<[string, string]> = [
      ['primary=missing', 'unknown_attachment'],
      ['primary=red_dot,primary=holo_sight', 'duplicate_attachment_slot'],
      ['primary=sniper_scope', 'attachment_not_compatible'],
      ['secondary=vertical_grip', 'attachment_not_compatible'],
      ['primary', 'invalid_attachment_selection'],
      ['tertiary=red_dot', 'invalid_attachment_selection'],
    ];
    for (const [attachments, reason] of cases) {
      const result = validateLoadout({
        classId: 'assault',
        primary: 'm4a1',
        secondary: 'm9',
        gadget: 'sledge_hammer',
        armor: 'heavy',
        attachments,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe(reason);
    }
  });
});
