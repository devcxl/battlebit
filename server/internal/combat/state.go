package combat

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/protocol"
)

// ActionKind describes an authoritative weapon action emitted by StepWeapon.
type ActionKind int

const (
	ActionFire ActionKind = iota + 1
	ActionReloadStart
	ActionReloadFinished
	ActionWeaponSwitched
	ActionADSChanged
)

// Action is one accepted weapon action for a tick.
type Action struct {
	Kind           ActionKind
	WeaponIndex    int
	Weapon         *Weapon
	AmmoRemaining  int
	ReserveRemain  int
	ADS            bool
	ReloadDuration float64
}

// Reject is a rejected client combat action recorded for auditing.
type Reject struct {
	Reason   string
	WeaponID string
}

// Reject reason codes (used in audit counters/logs and tests).
const (
	RejectDead            = "dead"
	RejectDowned          = "downed"
	RejectFireCooldown    = "fire_cooldown"
	RejectNoAmmo          = "no_ammo"
	RejectReloading       = "fire_reloading"
	RejectSwitching       = "fire_switching"
	RejectReloadInProg    = "reload_in_progress"
	RejectReloadFull      = "reload_full_mag"
	RejectReloadNoReserve = "reload_no_reserve"
	RejectSwitchInProg    = "switch_in_progress"
	RejectInvalidSlot     = "invalid_slot"
	RejectADSReloading    = "ads_reloading"
	RejectADSSwitching    = "ads_switching"
)

// WeaponInstance is the mutable ammo state of one equipped weapon slot.
// Effective holds the server-computed effective weapon config (base weapon +
// attachment modifiers) when attachments are selected; nil means base registry
// config is used.
type WeaponInstance struct {
	ID          string
	Attachments []string
	Ammo        int
	Reserve     int
	Effective   *Weapon
}

// WeaponState is the authoritative per-player weapon state machine.
type WeaponState struct {
	Weapons     []WeaponInstance
	Active      int
	FireTimer   float64 // seconds until next shot allowed
	Reloading   bool
	ReloadTime  float64 // remaining seconds
	ReloadSlot  int
	Switching   bool
	SwitchTime  float64 // remaining seconds
	SwitchTo    int
	ADS         bool
	ADSProgress float64
	lastButtons uint16
	initialized bool

	// Class passive modifiers (T17). Values <= 1 are normalized by
	// passiveMult; zero preserves legacy behavior.
	ReloadSpeedMultiplier float64
	ADSSpeedMultiplier    float64
	SwitchSpeedMultiplier float64
}

// SetPassiveModifiers installs class passive timing multipliers (<=0 treated
// as 1.0). They affect reload/ADS/switch durations in StepWeapon.
func (s *WeaponState) SetPassiveModifiers(reload, ads, switchSpeed float64) {
	if s == nil {
		return
	}
	s.ReloadSpeedMultiplier = reload
	s.ADSSpeedMultiplier = ads
	s.SwitchSpeedMultiplier = switchSpeed
}

func passiveMult(v float64) float64 {
	if v <= 0 {
		return 1
	}
	return v
}

// NewWeaponState creates a loaded weapon state from a registry loadout.
// When loadout is empty the registry default loadout is used.
func NewWeaponState(reg *Registry, loadout []string) WeaponState {
	if reg == nil {
		return WeaponState{}
	}
	if len(loadout) == 0 {
		loadout = reg.DefaultLoadout
	}
	st := WeaponState{Weapons: make([]WeaponInstance, 0, len(loadout)), initialized: true}
	for _, id := range loadout {
		w, ok := reg.WeaponByID(id)
		if !ok {
			continue
		}
		st.Weapons = append(st.Weapons, WeaponInstance{
			ID:      w.ID,
			Ammo:    w.MagazineSize,
			Reserve: w.ReserveAmmo,
		})
	}
	return st
}

// NewWeaponStateWithWeapons creates a weapon state from server-computed
// effective weapon configs (base weapon + attachments). Ammo/reserve start at
// the effective capacity.
func NewWeaponStateWithWeapons(effective []*Weapon) WeaponState {
	st := WeaponState{Weapons: make([]WeaponInstance, 0, len(effective)), initialized: true}
	for _, w := range effective {
		if w == nil {
			continue
		}
		st.Weapons = append(st.Weapons, WeaponInstance{
			ID:        w.ID,
			Ammo:      w.MagazineSize,
			Reserve:   w.ReserveAmmo,
			Effective: w,
		})
	}
	return st
}

// weaponForSlot resolves the effective (or base) weapon config for a slot.
func (s *WeaponState) weaponForSlot(reg *Registry, idx int) *Weapon {
	if s == nil || idx < 0 || idx >= len(s.Weapons) {
		return nil
	}
	if eff := s.Weapons[idx].Effective; eff != nil {
		return eff
	}
	if reg == nil {
		return nil
	}
	w, _ := reg.WeaponByID(s.Weapons[idx].ID)
	return w
}

// ActiveWeapon returns the currently equipped weapon config.
func (s *WeaponState) ActiveWeapon(reg *Registry) *Weapon {
	if s == nil || s.Active < 0 || s.Active >= len(s.Weapons) {
		return nil
	}
	return s.weaponForSlot(reg, s.Active)
}

// ActiveAmmo returns current magazine and reserve ammo for the active slot.
func (s *WeaponState) ActiveAmmo(reg *Registry) (ammo, reserve int, weapon *Weapon) {
	if s == nil || s.Active < 0 || s.Active >= len(s.Weapons) {
		return 0, 0, nil
	}
	inst := s.Weapons[s.Active]
	return inst.Ammo, inst.Reserve, s.ActiveWeapon(reg)
}

// SetAmmo overrides the active slot ammo (used by tests/tools).
func (s *WeaponState) SetAmmo(ammo, reserve int) {
	if s == nil || s.Active < 0 || s.Active >= len(s.Weapons) {
		return
	}
	if ammo < 0 {
		ammo = 0
	}
	if reserve < 0 {
		reserve = 0
	}
	s.Weapons[s.Active].Ammo = ammo
	s.Weapons[s.Active].Reserve = reserve
}

// StepWeapon advances timers and processes one tick of weapon input. It
// returns accepted actions and rejected attempts (which the room records in
// audit logs/counters). all buttons are edge-detected internally; held Fire
// performs automatic fire at the configured rate.
func StepWeapon(reg *Registry, cfg Config, st *WeaponState, buttons uint16, dt float64, alive bool) ([]Action, []Reject) {
	if reg == nil || st == nil || len(st.Weapons) == 0 {
		return nil, nil
	}
	if dt < 0 {
		dt = 0
	}
	if !st.initialized {
		st.initialized = true
	}
	var actions []Action
	var rejects []Reject
	reloadMult := passiveMult(st.ReloadSpeedMultiplier)
	adsMult := passiveMult(st.ADSSpeedMultiplier)
	switchMult := passiveMult(st.SwitchSpeedMultiplier)
	active := st.ActiveWeapon(reg)
	activeID := ""
	if active != nil {
		activeID = active.ID
	}

	// Timers first: cooldown, reload completion, switch completion.
	if st.FireTimer > 0 {
		st.FireTimer -= dt
		if st.FireTimer < 1e-9 {
			st.FireTimer = 0
		}
	}
	if st.Reloading {
		st.ReloadTime -= dt
		if st.ReloadTime <= 0 {
			st.Reloading = false
			st.ReloadTime = 0
			idx := st.ReloadSlot
			if idx >= 0 && idx < len(st.Weapons) {
				w := st.weaponForSlot(reg, idx)
				if w != nil {
					needed := w.MagazineSize - st.Weapons[idx].Ammo
					if needed < 0 {
						needed = 0
					}
					load := needed
					if load > st.Weapons[idx].Reserve {
						load = st.Weapons[idx].Reserve
					}
					st.Weapons[idx].Ammo += load
					st.Weapons[idx].Reserve -= load
					actions = append(actions, Action{
						Kind:          ActionReloadFinished,
						WeaponIndex:   idx,
						Weapon:        w,
						AmmoRemaining: st.Weapons[idx].Ammo,
						ReserveRemain: st.Weapons[idx].Reserve,
					})
				}
			}
		}
	}
	if st.Switching {
		st.SwitchTime -= dt
		if st.SwitchTime <= 0 {
			st.Switching = false
			st.SwitchTime = 0
			if st.SwitchTo >= 0 && st.SwitchTo < len(st.Weapons) {
				st.Active = st.SwitchTo
				if w := st.weaponForSlot(reg, st.Active); w != nil {
					actions = append(actions, Action{
						Kind:          ActionWeaponSwitched,
						WeaponIndex:   st.Active,
						Weapon:        w,
						AmmoRemaining: st.Weapons[st.Active].Ammo,
						ReserveRemain: st.Weapons[st.Active].Reserve,
					})
				}
			}
		}
	}

	pressed := buttons &^ st.lastButtons
	defer func() { st.lastButtons = buttons }()

	if !alive {
		st.ADS = false
		if pressed&protocol.ButtonFire != 0 {
			rejects = append(rejects, Reject{Reason: RejectDead, WeaponID: activeID})
		}
		if pressed&protocol.ButtonReload != 0 {
			rejects = append(rejects, Reject{Reason: RejectDead, WeaponID: activeID})
		}
		if pressed&(protocol.ButtonSwitchWeapon|protocol.ButtonWeaponSlot1|protocol.ButtonWeaponSlot2) != 0 {
			rejects = append(rejects, Reject{Reason: RejectDead, WeaponID: activeID})
		}
		return actions, rejects
	}

	// ADS state (held button; transitions over Weapon.ADSTime). ADS is
	// unavailable while switching/reloading; trigger presses are audited.
	adsHeld := buttons&protocol.ButtonADS != 0
	wasADS := st.ADS
	if adsHeld {
		switch {
		case st.Switching:
			if pressed&protocol.ButtonADS != 0 {
				rejects = append(rejects, Reject{Reason: RejectADSSwitching, WeaponID: activeID})
			}
			st.ADS = false
			st.ADSProgress = 0
		case st.Reloading:
			if pressed&protocol.ButtonADS != 0 {
				rejects = append(rejects, Reject{Reason: RejectADSReloading, WeaponID: activeID})
			}
			st.ADS = false
			st.ADSProgress = 0
		case active != nil:
			if active.ADSTime <= 0 {
				st.ADS = true
				st.ADSProgress = 1
			} else if !st.ADS {
				st.ADSProgress += dt * adsMult / active.ADSTime
				if st.ADSProgress >= 1-1e-9 {
					st.ADS = true
					st.ADSProgress = 1
				}
			}
		}
	} else if st.ADS || st.ADSProgress > 0 {
		st.ADS = false
		st.ADSProgress = 0
	}
	if st.ADS != wasADS {
		actions = append(actions, Action{
			Kind:        ActionADSChanged,
			WeaponIndex: st.Active,
			Weapon:      active,
			ADS:         st.ADS,
		})
	}

	// Weapon slot / switch actions (edge-triggered).
	slotTarget := -1
	if pressed&protocol.ButtonWeaponSlot1 != 0 {
		slotTarget = 0
	}
	if pressed&protocol.ButtonWeaponSlot2 != 0 {
		if len(st.Weapons) > 1 {
			slotTarget = 1
		} else {
			rejects = append(rejects, Reject{Reason: RejectInvalidSlot, WeaponID: activeID})
		}
	}
	if pressed&protocol.ButtonSwitchWeapon != 0 && slotTarget < 0 {
		if len(st.Weapons) > 1 {
			slotTarget = (st.Active + 1) % len(st.Weapons)
		} else {
			rejects = append(rejects, Reject{Reason: RejectInvalidSlot, WeaponID: activeID})
		}
	}
	if slotTarget >= 0 {
		switch {
		case st.Switching:
			rejects = append(rejects, Reject{Reason: RejectSwitchInProg, WeaponID: activeID})
		case slotTarget >= len(st.Weapons) || slotTarget < 0:
			rejects = append(rejects, Reject{Reason: RejectInvalidSlot, WeaponID: activeID})
		case slotTarget == st.Active || (st.Switching && slotTarget == st.SwitchTo):
			rejects = append(rejects, Reject{Reason: RejectInvalidSlot, WeaponID: activeID})
		default:
			targetW := st.weaponForSlot(reg, slotTarget)
			if targetW == nil {
				rejects = append(rejects, Reject{Reason: RejectInvalidSlot, WeaponID: activeID})
			} else {
				// Switching cancels any ongoing reload.
				st.Reloading = false
				st.ReloadTime = 0
				st.ADS = false
				st.Switching = true
				st.SwitchTo = slotTarget
				st.SwitchTime = targetW.SwitchTime / switchMult
				if st.SwitchTime <= 0 {
					st.Switching = false
					st.Active = slotTarget
					actions = append(actions, Action{
						Kind:          ActionWeaponSwitched,
						WeaponIndex:   st.Active,
						Weapon:        targetW,
						AmmoRemaining: st.Weapons[st.Active].Ammo,
						ReserveRemain: st.Weapons[st.Active].Reserve,
					})
				}
			}
		}
	}

	// Reload action (edge-triggered).
	if pressed&protocol.ButtonReload != 0 {
		switch {
		case st.Reloading:
			rejects = append(rejects, Reject{Reason: RejectReloadInProg, WeaponID: activeID})
		case st.Switching:
			rejects = append(rejects, Reject{Reason: RejectSwitchInProg, WeaponID: activeID})
		case active == nil:
			rejects = append(rejects, Reject{Reason: RejectInvalidSlot, WeaponID: activeID})
		case st.Weapons[st.Active].Ammo >= active.MagazineSize:
			rejects = append(rejects, Reject{Reason: RejectReloadFull, WeaponID: activeID})
		case st.Weapons[st.Active].Reserve <= 0:
			rejects = append(rejects, Reject{Reason: RejectReloadNoReserve, WeaponID: activeID})
		default:
			st.Reloading = true
			st.ReloadSlot = st.Active
			st.ReloadTime = active.ReloadTime / reloadMult
			st.ADS = false
			actions = append(actions, Action{
				Kind:           ActionReloadStart,
				WeaponIndex:    st.Active,
				Weapon:         active,
				AmmoRemaining:  st.Weapons[st.Active].Ammo,
				ReserveRemain:  st.Weapons[st.Active].Reserve,
				ReloadDuration: st.ReloadTime,
			})
			if st.ReloadTime <= 0 {
				st.Reloading = false
				needed := active.MagazineSize - st.Weapons[st.Active].Ammo
				load := needed
				if load > st.Weapons[st.Active].Reserve {
					load = st.Weapons[st.Active].Reserve
				}
				st.Weapons[st.Active].Ammo += load
				st.Weapons[st.Active].Reserve -= load
				actions = append(actions, Action{
					Kind:          ActionReloadFinished,
					WeaponIndex:   st.Active,
					Weapon:        active,
					AmmoRemaining: st.Weapons[st.Active].Ammo,
					ReserveRemain: st.Weapons[st.Active].Reserve,
				})
			}
		}
	}

	// Fire action (held = automatic; edge early press = illegal rate).
	fireHeld := buttons&protocol.ButtonFire != 0
	firePressed := pressed&protocol.ButtonFire != 0
	if fireHeld {
		switch {
		case st.Switching:
			if firePressed {
				rejects = append(rejects, Reject{Reason: RejectSwitching, WeaponID: activeID})
			}
		case st.Reloading:
			if firePressed {
				rejects = append(rejects, Reject{Reason: RejectReloading, WeaponID: activeID})
			}
		case active == nil:
			if firePressed {
				rejects = append(rejects, Reject{Reason: RejectInvalidSlot, WeaponID: activeID})
			}
		default:
			canFire := false
			if firePressed {
				if st.FireTimer > cfg.FireRateTolerance {
					rejects = append(rejects, Reject{Reason: RejectFireCooldown, WeaponID: activeID})
				} else {
					canFire = true
				}
			} else if st.FireTimer <= 0 {
				// Held automatic fire only shoots when the real cooldown elapsed.
				canFire = true
			}
			if canFire {
				if st.Weapons[st.Active].Ammo <= 0 {
					if firePressed {
						rejects = append(rejects, Reject{Reason: RejectNoAmmo, WeaponID: activeID})
					}
				} else {
					st.Weapons[st.Active].Ammo--
					st.FireTimer = 1.0 / active.FireRate
					actions = append(actions, Action{
						Kind:          ActionFire,
						WeaponIndex:   st.Active,
						Weapon:        active,
						AmmoRemaining: st.Weapons[st.Active].Ammo,
						ReserveRemain: st.Weapons[st.Active].Reserve,
					})
				}
			}
		}
	}
	return actions, rejects
}

// clampCooldown keeps tiny floating errors from leaking into digests.
func clampCooldown(v float64) float64 {
	if math.Abs(v) < 1e-12 {
		return 0
	}
	return v
}

// NormalizeCoin is a no-op guard kept for callers that round timers.
func NormalizeCoin(v float64) float64 { return clampCooldown(v) }
