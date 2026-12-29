import { fireEvent, render, screen } from '@testing-library/react';
import { LoadoutPanel } from './LoadoutPanel';
import { LOADOUT_STORAGE_KEY, defaultLoadoutForClass } from '../classes/loadout';
import { computeEffectiveWeapon } from '../combat/attachments';
import {
  effectiveWeaponStatsFromConfig,
  serializeEffectiveStats,
} from '../combat/effective-stats';
import { getWeaponById } from '../combat/weapons';
import type { LoadoutState } from '../protocol';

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

describe('LoadoutPanel', () => {
  let storage: Storage;

  beforeEach(() => {
    storage = installMemoryStorage();
  });

  it('switches classes, filters weapon pool and shows class stats', () => {
    const onChange = vi.fn();
    render(<LoadoutPanel onChange={onChange} />);
    expect(screen.getByTestId('loadout-panel')).toHaveAttribute('data-class-id', 'assault');
    expect(screen.getByTestId('loadout-bandages')).toHaveTextContent('6');

    fireEvent.click(screen.getByTestId('loadout-class-medic'));
    expect(screen.getByTestId('loadout-class-medic')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('loadout-bandages')).toHaveTextContent('20');
    expect(screen.getByTestId('loadout-primary')).toHaveValue('mp7');
    const medicPrimaryOptions = Array.from(
      (screen.getByTestId('loadout-primary') as HTMLSelectElement).options,
    ).map((o) => o.value);
    expect(medicPrimaryOptions).toContain('m4a1');
    expect(medicPrimaryOptions).not.toContain('m249');
    expect(medicPrimaryOptions).not.toContain('m200');

    fireEvent.click(screen.getByTestId('loadout-class-support'));
    expect(screen.getByTestId('loadout-bandages')).toHaveTextContent('6');
    expect(screen.getByTestId('loadout-vitals')).toHaveTextContent('125 HP');
    const supportOptions = Array.from(
      (screen.getByTestId('loadout-primary') as HTMLSelectElement).options,
    ).map((o) => o.value);
    expect(supportOptions).toEqual(expect.arrayContaining(['l86a1', 'mg36', 'm249', 'ultimax_100']));
    expect(supportOptions).not.toContain('m4a1');

    expect(onChange).toHaveBeenCalled();
    expect(onChange.mock.calls[onChange.mock.calls.length - 1][0].classId).toBe('support');
    expect(JSON.parse(storage.getItem(LOADOUT_STORAGE_KEY) ?? '{}').classId).toBe('support');
  });

  it('selects legal weapon/gadget/armor options and updates displayed armor', () => {
    render(<LoadoutPanel />);
    fireEvent.click(screen.getByTestId('loadout-class-recon'));
    expect(screen.getByTestId('loadout-bandages')).toHaveTextContent('5');
    expect(screen.getByTestId('loadout-vitals')).toHaveTextContent('90 HP');
    fireEvent.change(screen.getByTestId('loadout-primary'), { target: { value: 'svd' } });
    fireEvent.change(screen.getByTestId('loadout-secondary'), { target: { value: 'desert_eagle' } });
    fireEvent.change(screen.getByTestId('loadout-gadget'), { target: { value: 'grappling_hook' } });
    fireEvent.change(screen.getByTestId('loadout-armor'), { target: { value: 'ranger' } });
    expect(screen.getByTestId('loadout-armor-value')).toHaveTextContent('35 甲');
    expect(screen.queryByTestId('loadout-error')).not.toBeInTheDocument();
    const saved = JSON.parse(storage.getItem(LOADOUT_STORAGE_KEY) ?? '{}');
    expect(saved).toEqual({
      classId: 'recon',
      primary: 'svd',
      secondary: 'desert_eagle',
      gadget: 'grappling_hook',
      armor: 'ranger',
    });
    expect(screen.getByTestId('loadout-passives')).not.toHaveTextContent('无');
    expect(screen.getByTestId('loadout-captain-note')).toHaveTextContent('任意兵种');
  });

  it('shows an error for invalid persisted loadout and falls back to a legal default', () => {
    storage.setItem(LOADOUT_STORAGE_KEY, JSON.stringify({
      classId: 'medic', primary: 'm249', secondary: 'm9', gadget: 'medic_kit', armor: 'standard',
    }));
    render(<LoadoutPanel />);
    expect(screen.getByTestId('loadout-error')).toHaveTextContent('武器池');
    expect(screen.getByTestId('loadout-panel')).toHaveAttribute('data-class-id', 'assault');
    // Selecting a legal class clears the stale error and saves the valid loadout.
    fireEvent.click(screen.getByTestId('loadout-class-engineer'));
    expect(screen.queryByTestId('loadout-error')).not.toBeInTheDocument();
    expect(JSON.parse(storage.getItem(LOADOUT_STORAGE_KEY) ?? '{}')).toEqual(
      defaultLoadoutForClass('engineer'),
    );
  });
});

describe('LoadoutPanel full weapon and attachment browser', () => {
  let storage: Storage;
  beforeEach(() => {
    storage = installMemoryStorage();
  });

  it('browses all 47 official weapons with category filter/search and blocks illegal class picks', () => {
    const onChange = vi.fn();
    render(<LoadoutPanel onChange={onChange} />);
    const browser = screen.getByTestId('loadout-weapon-browser');
    const optionButtons = browser.querySelectorAll('[data-testid^="loadout-weapon-option-"]');
    expect(optionButtons).toHaveLength(47);
    for (const btn of Array.from(optionButtons)) {
      expect(btn).toHaveAttribute('data-unlocked', 'true');
      expect(btn.textContent).toContain('默认解锁');
    }
    // All 9 categories present in the filter.
    const category = screen.getByTestId('loadout-weapon-category') as HTMLSelectElement;
    const catValues = Array.from(category.options).map((o) => o.value);
    expect(catValues).toEqual(
      expect.arrayContaining(['all', 'ar', 'carbine', 'pdw', 'smg', 'lsg', 'lmg', 'dmr', 'sniper', 'pistol']),
    );

    // Category filter: sniper has 7 official weapons.
    fireEvent.change(category, { target: { value: 'sniper' } });
    expect(
      browser.querySelectorAll('[data-testid^="loadout-weapon-option-"]'),
    ).toHaveLength(7);
    expect(screen.queryByTestId('loadout-weapon-option-m4a1')).not.toBeInTheDocument();
    // Assault cannot take sniper M200; Recon can.
    expect(screen.getByTestId('loadout-weapon-option-m200')).toBeDisabled();
    fireEvent.click(screen.getByTestId('loadout-class-recon'));
    expect(screen.getByTestId('loadout-weapon-option-m200')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('loadout-class-assault'));

    // Search across id/name.
    fireEvent.change(category, { target: { value: 'all' } });
    fireEvent.change(screen.getByTestId('loadout-weapon-search'), { target: { value: 'ak74' } });
    expect(screen.getByTestId('loadout-weapon-option-ak74')).toBeInTheDocument();
    expect(screen.queryByTestId('loadout-weapon-option-m200')).not.toBeInTheDocument();

    // Assault can equip AK74 via the browser (all weapons default-unlocked).
    fireEvent.click(screen.getByTestId('loadout-weapon-option-ak74'));
    expect(screen.getByTestId('loadout-primary')).toHaveValue('ak74');
    expect(JSON.parse(storage.getItem(LOADOUT_STORAGE_KEY) ?? '{}').primary).toBe('ak74');

    // Support pool is lsg/lmg only: M4A1 is visible but disabled with reason.
    fireEvent.change(screen.getByTestId('loadout-weapon-search'), { target: { value: 'm4a1' } });
    fireEvent.click(screen.getByTestId('loadout-class-support'));
    const m4a1 = screen.getByTestId('loadout-weapon-option-m4a1');
    expect(m4a1).toBeDisabled();
    expect(m4a1).toHaveAttribute('data-reason', 'weapon_not_allowed');
    expect(m4a1).toHaveTextContent('不在 支援兵 武器池');
    fireEvent.click(m4a1);
    expect(screen.getByTestId('loadout-primary')).not.toHaveValue('m4a1');

    // Pistols equip via secondary slot for every class.
    fireEvent.change(screen.getByTestId('loadout-weapon-search'), { target: { value: 'desert_eagle' } });
    const pistol = screen.getByTestId('loadout-weapon-option-desert_eagle');
    expect(pistol).not.toBeDisabled();
    fireEvent.click(pistol);
    expect(screen.getByTestId('loadout-secondary')).toHaveValue('desert_eagle');
  });

  it('browses all attachments per slot, blocks incompatible combos with reasons, equips/removes legal ones', () => {
    const onChange = vi.fn();
    render(<LoadoutPanel onChange={onChange} />);
    const primaryCatalog = screen.getByTestId('loadout-attachment-catalog-primary');
    // All 7 slots rendered for the primary weapon.
    for (const slot of ['optic', 'muzzle', 'underbarrel', 'magazine', 'stock', 'grip', 'laser']) {
      expect(
        screen.getByTestId(`loadout-attachment-catalog-group-primary-${slot}`),
      ).toBeInTheDocument();
    }
    // All 25 attachments are represented (legal pick buttons + disabled blocked buttons).
    const primaryItems = primaryCatalog.querySelectorAll('[data-attachment-id]');
    expect(primaryItems).toHaveLength(25);
    // Sniper Scope is incompatible with M4A1 and blocked with a reason.
    const blocked = screen.getByTestId('loadout-attachment-blocked-primary-sniper_scope');
    expect(blocked).toBeDisabled();
    expect(blocked).toHaveAttribute('data-reason', 'attachment_not_compatible');
    expect(blocked).toHaveTextContent('不兼容 M4A1');
    fireEvent.click(blocked);
    expect(JSON.parse(storage.getItem(LOADOUT_STORAGE_KEY) ?? '{}').attachments).toBeUndefined();

    // Equip legal attachments across slots via the catalog buttons.
    fireEvent.click(screen.getByTestId('loadout-attachment-pick-primary-red_dot'));
    fireEvent.click(screen.getByTestId('loadout-attachment-pick-primary-suppressor'));
    fireEvent.click(screen.getByTestId('loadout-attachment-pick-primary-extended_mag'));
    fireEvent.click(screen.getByTestId('loadout-attachment-pick-secondary-laser_sight'));
    expect(screen.queryByTestId('loadout-error')).not.toBeInTheDocument();
    const saved = JSON.parse(storage.getItem(LOADOUT_STORAGE_KEY) ?? '{}');
    expect(saved.attachments).toBe(
      'primary=extended_mag,primary=red_dot,primary=suppressor,secondary=laser_sight',
    );
    expect(screen.getByTestId('loadout-attachment-pick-primary-red_dot')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Remove (卸下) one attachment.
    fireEvent.click(screen.getByTestId('loadout-attachment-remove-primary-optic'));
    expect(JSON.parse(storage.getItem(LOADOUT_STORAGE_KEY) ?? '{}').attachments).toBe(
      'primary=extended_mag,primary=suppressor,secondary=laser_sight',
    );

    // Pistol has no legal underbarrel/stock/grip; empty reason shown, vertical grip blocked.
    expect(
      screen.getByTestId('loadout-attachment-empty-secondary-underbarrel'),
    ).toHaveTextContent('无兼容的下挂附件');
    const pistolGrip = screen.getByTestId('loadout-attachment-blocked-secondary-vertical_grip');
    expect(pistolGrip).toBeDisabled();
    expect(pistolGrip).toHaveTextContent('不兼容 M9');
    expect(onChange).toHaveBeenCalled();
  });
});

describe('LoadoutPanel effective stats and server authority', () => {
  let storage: Storage;
  beforeEach(() => {
    storage = installMemoryStorage();
  });

  it('previews damage/fire rate/recoil/spread/ADS/reload/mag/muzzle/headshot/falloff stats', () => {
    render(<LoadoutPanel />);
    fireEvent.change(screen.getByTestId('loadout-attachment-primary-optic'), {
      target: { value: 'red_dot' },
    });
    fireEvent.change(screen.getByTestId('loadout-attachment-primary-magazine'), {
      target: { value: 'extended_mag' },
    });
    expect(screen.getByTestId('loadout-effective-primary')).toHaveAttribute('data-source', 'local');
    expect(screen.getByTestId('loadout-stat-primary-magazineSize')).toHaveAttribute('data-value', '40');
    for (const key of [
      'damage',
      'fireRate',
      'recoilPitch',
      'recoilYaw',
      'spreadHip',
      'spreadAds',
      'adsTime',
      'reloadTime',
      'magazineSize',
      'reserveAmmo',
      'muzzleVelocity',
      'headshotMultiplier',
      'falloff',
      'audioSlot',
    ]) {
      expect(screen.getByTestId(`loadout-stat-primary-${key}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId('loadout-effective-primary')).toHaveTextContent('Red Dot');
    expect(screen.getByTestId('loadout-effective-secondary')).toBeInTheDocument();
  });

  it('uses server-confirmed effectiveStats and flags local preview mismatch', () => {
    storage.setItem(
      LOADOUT_STORAGE_KEY,
      JSON.stringify({
        classId: 'assault',
        primary: 'm4a1',
        secondary: 'm9',
        gadget: 'sledge_hammer',
        armor: 'heavy',
        attachments: 'primary=extended_mag,primary=red_dot',
      }),
    );
    const m4a1 = getWeaponById('m4a1')!;
    const localPrimary = effectiveWeaponStatsFromConfig(
      computeEffectiveWeapon(m4a1, ['red_dot', 'extended_mag']),
    );
    const serverPrimary = {
      ...localPrimary,
      damage: 33.5,
      magazineSize: 40,
      spread: { ...localPrimary.spread, ads: 0.005 },
    };
    const state: LoadoutState = {
      accepted: true,
      reason: '',
      classId: 'assault',
      primary: 'm4a1',
      secondary: 'm9',
      gadget: 'sledge_hammer',
      armor: 'heavy',
      bandages: 6,
      maxArmor: 50,
      maxHealth: 100,
      moveSpeedMultiplier: 1,
      damageReduction: 0.12,
      isCaptain: false,
      playerId: 1,
      applied: false,
      attachments: 'primary=extended_mag,primary=red_dot',
      effectiveStats: serializeEffectiveStats({ primary: serverPrimary }),
    };
    const { rerender } = render(<LoadoutPanel />);
    expect(screen.getByTestId('loadout-stat-primary-damage')).toHaveAttribute(
      'data-value',
      String(m4a1.damage),
    );
    rerender(<LoadoutPanel serverState={state} />);
    expect(screen.getByTestId('loadout-effective-primary')).toHaveAttribute(
      'data-source',
      'server',
    );
    expect(screen.getByTestId('loadout-stat-primary-damage')).toHaveAttribute(
      'data-value',
      '33.5',
    );
    expect(screen.getByTestId('loadout-stat-primary-damage')).toHaveAttribute(
      'data-source',
      'server',
    );
    expect(screen.getByTestId('loadout-stat-primary-spreadAds')).toHaveAttribute(
      'data-value',
      '0.005',
    );
    expect(screen.getByTestId('loadout-effective-mismatch-primary')).toHaveTextContent(
      '已采用服务器确认数值',
    );
    // Unrelated table stats still reflect class/armor selection.
    expect(screen.getByTestId('loadout-armor-value')).toHaveTextContent('50 甲');
  });

  it('shows server rejection reason for a bypassed illegal combination', () => {
    render(
      <LoadoutPanel
        serverState={{
          accepted: false,
          reason: 'attachment_not_compatible',
          classId: 'assault',
          primary: 'm4a1',
          secondary: 'm9',
          gadget: 'sledge_hammer',
          armor: 'heavy',
          bandages: 6,
          maxArmor: 50,
          maxHealth: 100,
          moveSpeedMultiplier: 1,
          damageReduction: 0.12,
          isCaptain: false,
          playerId: 1,
          applied: true,
          attachments: 'primary=red_dot',
        }}
      />,
    );
    expect(screen.getByTestId('loadout-server-rejection')).toHaveTextContent(
      '附件不兼容当前武器',
    );
  });
});

describe('LoadoutPanel attachments', () => {
  let storage: Storage;
  beforeEach(() => {
    storage = installMemoryStorage();
  });

  it('filters legal attachments per weapon and persists canonical selection', () => {
    render(<LoadoutPanel />);
    // m4a1 supports optic/muzzle/underbarrel/magazine/stock/grip/laser.
    const optic = screen.getByTestId('loadout-attachment-primary-optic') as HTMLSelectElement;
    const opticValues = Array.from(optic.options).map((o) => o.value);
    expect(opticValues).toContain('red_dot');
    expect(opticValues).not.toContain('sniper_scope');
    // Pistols have no underbarrel options, so that selector is not rendered.
    expect(screen.queryByTestId('loadout-attachment-secondary-underbarrel')).not.toBeInTheDocument();
    expect(screen.getByTestId('loadout-attachment-secondary-laser')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('loadout-attachment-primary-optic'), {
      target: { value: 'red_dot' },
    });
    fireEvent.change(screen.getByTestId('loadout-attachment-primary-magazine'), {
      target: { value: 'extended_mag' },
    });
    fireEvent.change(screen.getByTestId('loadout-attachment-secondary-laser'), {
      target: { value: 'laser_sight' },
    });
    expect(screen.queryByTestId('loadout-error')).not.toBeInTheDocument();
    const saved = JSON.parse(storage.getItem(LOADOUT_STORAGE_KEY) ?? '{}');
    expect(saved.attachments).toBe(
      'primary=extended_mag,primary=red_dot,secondary=laser_sight',
    );
    expect(screen.getByTestId('loadout-effective-primary')).toHaveTextContent('弹匣 40');
    expect(screen.getByTestId('loadout-effective-primary')).toHaveTextContent('Red Dot');
  });
});
