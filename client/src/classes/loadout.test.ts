import {
  CLASS_IDS,
  defaultLoadoutForClass,
  getClassDefinition,
  getClassesData,
  loadInitialLoadoutState,
  loadSavedLoadout,
  LOADOUT_STORAGE_KEY,
  saveLoadout,
  validateLoadout,
  weaponsForClass,
} from './loadout';

function installMemoryStorage(): Storage {
  const data = new Map<string, string>();
  const storage = {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    removeItem: (key: string) => { data.delete(key); },
    setItem: (key: string, value: string) => { data.set(key, String(value)); },
  } as Storage;
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  return storage;
}

describe('five-class loadout data and validation', () => {
  let storage: Storage;
  beforeEach(() => {
    storage = installMemoryStorage();
  });

  it('defines all five classes with facts-baseline bandages and pools', () => {
    const data = getClassesData();
    expect(data.classes.map((c) => c.id)).toEqual([...CLASS_IDS]);
    const medic = getClassDefinition('medic')!;
    expect(medic.bandages).toBe(20);
    for (const id of ['assault', 'engineer', 'support']) {
      const bandages = getClassDefinition(id)!.bandages;
      expect(bandages).toBeGreaterThanOrEqual(5);
      expect(bandages).toBeLessThanOrEqual(6);
    }
    expect(getClassDefinition('recon')!.bandages).toBe(5);
    expect(getClassDefinition('squad_leader')).toBeUndefined();

    const support = getClassDefinition('support')!;
    expect(support.weaponCategories).toEqual(['lsg', 'lmg']);
    expect(weaponsForClass(support, 'primary').every((w) => ['lsg', 'lmg'].includes(w.category))).toBe(true);
    const recon = getClassDefinition('recon')!;
    expect(weaponsForClass(recon, 'primary').every((w) => ['sniper', 'dmr'].includes(w.category))).toBe(true);
  });

  it('resolves legal default and custom loadouts for every class', () => {
    for (const id of CLASS_IDS) {
      const loadout = defaultLoadoutForClass(id);
      const result = validateLoadout(loadout);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.loadout.classId).toBe(id);
        expect(result.classDef.id).toBe(id);
      }
    }
    expect(validateLoadout({
      classId: 'medic', primary: 'm4a1', secondary: 'glock18', gadget: 'medic_kit', armor: 'heavy',
    }).ok).toBe(true);
    expect(validateLoadout({
      classId: 'engineer', primary: 'svd', secondary: 'usp', gadget: 'rpg7', armor: 'none',
    }).ok).toBe(true);
  });

  it('rejects illegal class, weapon pool, slot, gadget and armor combinations', () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ classId: 'squad_leader', primary: 'm4a1', secondary: 'm9', gadget: 'sledge_hammer', armor: 'heavy' }, 'invalid_class'],
      [{ classId: 'medic', primary: 'm249', secondary: 'm9', gadget: 'medic_kit', armor: 'standard' }, 'weapon_not_allowed'],
      [{ classId: 'support', primary: 'm4a1', secondary: 'm9', gadget: 'heavy_ammo_kit', armor: 'heavy' }, 'weapon_not_allowed'],
      [{ classId: 'recon', primary: 'mp7', secondary: 'm9', gadget: 'air_drone', armor: 'light' }, 'weapon_not_allowed'],
      [{ classId: 'assault', primary: 'missing_gun', secondary: 'm9', gadget: 'sledge_hammer', armor: 'heavy' }, 'unknown_weapon'],
      [{ classId: 'assault', primary: 'm9', secondary: 'm9', gadget: 'sledge_hammer', armor: 'heavy' }, 'invalid_slot'],
      [{ classId: 'assault', primary: 'm4a1', secondary: 'm4a1', gadget: 'sledge_hammer', armor: 'heavy' }, 'invalid_slot'],
      [{ classId: 'medic', primary: 'mp7', secondary: 'm9', gadget: 'rpg7', armor: 'standard' }, 'invalid_gadget'],
      [{ classId: 'recon', primary: 'm200', secondary: 'm9', gadget: 'air_drone', armor: 'exo' }, 'invalid_armor'],
    ];
    for (const [input, reason] of cases) {
      const result = validateLoadout(input as never);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe(reason);
    }
    // The UI only offers legal primary options, so illegal weapons cannot be selected.
    const medic = getClassDefinition('medic')!;
    expect(weaponsForClass(medic, 'primary').some((w) => w.id === 'm249')).toBe(false);
  });

  it('persists valid loadouts and reports invalid stored data', () => {
    storage.clear();
    expect(loadSavedLoadout()).toBeNull();
    const med = defaultLoadoutForClass('medic');
    expect(saveLoadout(med)).toBe(true);
    expect(loadSavedLoadout()).toEqual(med);

    storage.setItem(LOADOUT_STORAGE_KEY, JSON.stringify({
      classId: 'medic', primary: 'm249', secondary: 'm9', gadget: 'medic_kit', armor: 'standard',
    }));
    expect(loadSavedLoadout()).toBeNull();
    const init = loadInitialLoadoutState();
    expect(init.error).toContain('无效');
    expect(init.loadout.classId).toBe('assault');
  });
});
