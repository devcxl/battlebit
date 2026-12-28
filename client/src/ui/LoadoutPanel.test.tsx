import { fireEvent, render, screen } from '@testing-library/react';
import { LoadoutPanel } from './LoadoutPanel';
import { LOADOUT_STORAGE_KEY, defaultLoadoutForClass } from '../classes/loadout';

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
