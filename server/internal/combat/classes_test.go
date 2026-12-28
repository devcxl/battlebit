package combat

import (
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/protocol"
)

func TestApplyDamageWithReduction(t *testing.T) {
	reg := defaultRegistry(t)
	rifle, _ := reg.WeaponByID("trial_rifle")
	base := ApplyDamage(rifle, 10, false, 100, 50)
	if base.Damage != 34 || base.ArmorDamage != 34 || base.NewArmor != 16 || base.NewHealth != 100 {
		t.Fatalf("base damage = %+v", base)
	}
	reduced := ApplyDamageWithReduction(rifle, 10, false, 100, 50, 0.12)
	if reduced.Damage != 30 || reduced.ArmorDamage != 30 || reduced.NewArmor != 20 || reduced.NewHealth != 100 {
		t.Fatalf("reduced damage = %+v, want 30 dmg/armor", reduced)
	}
	// Reduction is clamped and still respects armor-before-health ordering.
	heavy := ApplyDamageWithReduction(rifle, 10, false, 100, 0, 0.9)
	if heavy.Damage < 1 || heavy.HealthDamage != heavy.Damage {
		t.Fatalf("heavy reduction result = %+v", heavy)
	}
}

func TestPassiveTimingModifiers(t *testing.T) {
	reg := defaultRegistry(t)
	rifle, _ := reg.WeaponByID("trial_rifle")
	pistol, _ := reg.WeaponByID("trial_pistol")
	cfg := DefaultConfig()

	// Assault-style reload multiplier: ReloadDuration = reloadTime / 1.25.
	st := NewWeaponState(reg, []string{"trial_rifle", "trial_pistol"})
	st.SetPassiveModifiers(1.25, 1.2, 1.25)
	acts, _ := StepWeapon(reg, cfg, &st, protocol.ButtonFire, 1.0/60.0, true)
	if len(acts) != 1 {
		t.Fatalf("fire acts = %+v", acts)
	}
	acts, _ = StepWeapon(reg, cfg, &st, protocol.ButtonReload, 1.0/60.0, true)
	if len(acts) != 1 || acts[0].Kind != ActionReloadStart {
		t.Fatalf("reload acts = %+v", acts)
	}
	if want := rifle.ReloadTime / 1.25; math.Abs(acts[0].ReloadDuration-want) > 1e-9 {
		t.Fatalf("reload duration = %v, want %v", acts[0].ReloadDuration, want)
	}

	// Switching uses switchTime / 1.25.
	st2 := NewWeaponState(reg, []string{"trial_rifle", "trial_pistol"})
	st2.SetPassiveModifiers(1, 1, 1.25)
	_, rejects := StepWeapon(reg, cfg, &st2, protocol.ButtonSwitchWeapon, 1.0/60.0, true)
	if len(rejects) != 0 {
		t.Fatalf("switch rejects = %+v", rejects)
	}
	if want := pistol.SwitchTime / 1.25; math.Abs(st2.SwitchTime-want) > 1e-9 {
		t.Fatalf("switch time = %v, want %v", st2.SwitchTime, want)
	}

	// ADS duration shortened by ads multiplier: 0.2s at 60Hz = 12 ticks
	// baseline; with 1.2x it completes in 10 ticks.
	adsTicks := func(mult float64) int {
		st := NewWeaponState(reg, []string{"trial_rifle"})
		st.SetPassiveModifiers(1, mult, 1)
		for i := 1; i <= 30; i++ {
			_, _ = StepWeapon(reg, cfg, &st, protocol.ButtonADS, 1.0/60.0, true)
			if st.ADS {
				return i
			}
		}
		return -1
	}
	baseTicks := adsTicks(1)
	fastTicks := adsTicks(1.2)
	if baseTicks != 12 || fastTicks != 10 {
		t.Fatalf("ADS ticks base=%d fast=%d, want 12 and 10", baseTicks, fastTicks)
	}
}
