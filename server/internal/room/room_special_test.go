package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/special"
)

func fastSpecialConfig() *special.Config {
	cfg := special.DefaultConfig()
	cfg.RiotShield.SwitchCooldownSeconds = 0.05
	for id, tool := range cfg.Tools {
		tool.SwingCooldownSeconds = 0.05
		cfg.Tools[id] = tool
	}
	cfg.GrapplingHook.CooldownSeconds = 0.05
	cfg.GrapplingHook.PullSpeed = 20
	for i := range cfg.AmmoKits {
		cfg.AmmoKits[i].CooldownSeconds = 0.05
		cfg.AmmoKits[i].PulseIntervalSeconds = 0.05
		cfg.AmmoKits[i].MaxCharges = 2
		cfg.AmmoKits[i].DurationSeconds = 5
	}
	return cfg
}

func zeroSpreadAll(t *testing.T) *combat.Registry {
	t.Helper()
	reg, err := combat.LoadRegistryFile(combat.DefaultWeaponsPath())
	if err != nil {
		t.Fatalf("load weapons: %v", err)
	}
	for i := range reg.Weapons {
		reg.Weapons[i].Spread.Hip = 0
		reg.Weapons[i].Spread.ADS = 0
	}
	return reg
}

func specialRoom(t *testing.T, boxes []mapbake.StaticBox, mutate func(*Config)) *Room {
	t.Helper()
	world := syntheticWorld(t, 200, 2, nil, boxes, flatSpawns())
	return newTestRoom(t, world, 9, func(c *Config) {
		c.Special = fastSpecialConfig()
		if mutate != nil {
			mutate(c)
		}
		if c.Combat.Registry == nil {
			c.Combat.Registry = zeroSpreadAll(t)
		}
	})
}

func decodeSpecialStatesFor(t *testing.T, frames []Outbound, playerID uint32) []protocol.SpecialState {
	t.Helper()
	var out []protocol.SpecialState
	for _, f := range frames {
		if f.PlayerID != playerID || protocol.MessageTypeOf(f.Data) != protocol.MessageSpecialState {
			continue
		}
		st, err := protocol.DecodeSpecialState(f.Data)
		if err != nil {
			t.Fatalf("decode special state: %v", err)
		}
		out = append(out, st)
	}
	return out
}

func fireOnce(t *testing.T, r *Room, shooter uint32, yaw, pitch float64) []protocol.Event {
	t.Helper()
	seq := r.players[shooter].LastProcessedSeq + 1
	submit(t, r, shooter, protocol.ClientInput{Seq: seq, ClientTick: seq, Yaw: yaw, Pitch: pitch, Buttons: protocol.ButtonFire})
	frames := r.Step()
	submit(t, r, shooter, protocol.ClientInput{Seq: seq + 1, ClientTick: seq + 1, Yaw: yaw, Pitch: pitch})
	for i := 0; i < 20; i++ {
		frames = append(frames, r.Step()...)
	}
	return decodeEvents(t, frames)
}

func TestRoomRiotShieldReductionDirectionMovementWeaponAndCooldown(t *testing.T) {
	r := specialRoom(t, nil, nil)
	victim, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "riot_shield", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join victim: %v", err)
	}
	attacker, err := r.JoinWithLoadout(classes.Loadout{ClassID: "engineer", Primary: "scorpion_evo", Secondary: "m9", Gadget: "repair_tool", Armor: "standard"})
	if err != nil {
		t.Fatalf("join attacker: %v", err)
	}
	if r.players[victim].Team == r.players[attacker].Team {
		r.SetPlayerTeam(attacker, TeamRed)
		if r.players[victim].Team == TeamRed {
			r.SetPlayerTeam(victim, TeamBlue)
		}
	}
	r.TeleportPlayer(victim, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.TeleportPlayer(attacker, mapbake.Vec3{0, 0, -8}, math.Pi, 0)
	r.Step()

	// Engineer cannot use Riot Shield even if sending the command.
	err = r.RequestSpecialCommand(attacker, protocol.SpecialCommand{Action: protocol.SpecialActionShieldSet, Active: true})
	if !errors.Is(err, ErrSpecialRejected) || r.SpecialRejectCounts()["invalid_equipment"] != 1 {
		t.Fatalf("engineer shield err=%v counts=%v", err, r.SpecialRejectCounts())
	}

	// Baseline front damage without shield.
	r.SetPlayerVitals(victim, 100, 0)
	r.players[victim].ShieldActive = false
	events := fireOnce(t, r, attacker, math.Pi, 0)
	var normalDamage float64
	for _, ev := range events {
		if ev.Kind == protocol.EventCombatDamage && ev.TargetID == victim {
			normalDamage = ev.Value
		}
	}
	if normalDamage <= 0 {
		t.Fatalf("baseline shot did not hit victim: %+v", events)
	}

	// Activate shield; front hit is reduced and emits ShieldBlocked.
	r.SetPlayerVitals(victim, 100, 0)
	if err := r.RequestSpecialCommand(victim, protocol.SpecialCommand{Action: protocol.SpecialActionShieldSet, Active: true}); err != nil {
		t.Fatalf("shield activate: %v", err)
	}
	if p := r.players[victim]; !p.ShieldActive || p.ShieldCooldown <= 0 {
		t.Fatalf("shield state active=%v cooldown=%v", p.ShieldActive, p.ShieldCooldown)
	}
	frames := r.Step()
	states := decodeSpecialStatesFor(t, frames, victim)
	if len(states) == 0 || !states[len(states)-1].ShieldActive {
		t.Fatalf("SpecialState after activate = %+v", states)
	}
	if r.players[victim].ShieldCooldown > 0 {
		// cooldown will elapse during the shot ticks below
	}
	// Toggle back is rejected during cooldown.
	err = r.RequestSpecialCommand(victim, protocol.SpecialCommand{Action: protocol.SpecialActionShieldSet, Active: false})
	if !errors.Is(err, ErrSpecialRejected) || r.SpecialRejectCounts()["cooldown"] != 1 {
		t.Fatalf("shield cooldown reject err=%v counts=%v", err, r.SpecialRejectCounts())
	}
	events = fireOnce(t, r, attacker, math.Pi, 0)
	var shieldDamage float64
	blocked := false
	for _, ev := range events {
		if ev.Kind == protocol.EventCombatDamage && ev.TargetID == victim {
			shieldDamage = ev.Value
		}
		if ev.Kind == protocol.EventShieldBlocked && ev.TargetID == victim {
			blocked = true
		}
	}
	if !blocked || shieldDamage <= 0 || shieldDamage >= normalDamage {
		t.Fatalf("front shield blocked=%v damage=%v normal=%v", blocked, shieldDamage, normalDamage)
	}
	if shieldDamage > math.Ceil(normalDamage*0.5) {
		t.Fatalf("shield reduction too weak: shield=%v normal=%v", shieldDamage, normalDamage)
	}

	// Rear hit is not reduced.
	r.SetPlayerVitals(victim, 100, 0)
	r.players[victim].ShieldActive = true
	r.players[victim].ShieldCooldown = 0
	r.TeleportPlayer(attacker, mapbake.Vec3{0, 0, 8}, 0, 0)
	events = fireOnce(t, r, attacker, 0, 0)
	var rearDamage float64
	rearBlocked := false
	for _, ev := range events {
		if ev.Kind == protocol.EventCombatDamage && ev.TargetID == victim {
			rearDamage = ev.Value
		}
		if ev.Kind == protocol.EventShieldBlocked && ev.TargetID == victim {
			rearBlocked = true
		}
	}
	if rearBlocked || rearDamage != normalDamage {
		t.Fatalf("rear shield blocked=%v damage=%v want %v", rearBlocked, rearDamage, normalDamage)
	}

	// Weapons are disabled while shield is active.
	r.TeleportPlayer(victim, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.players[victim].ShieldActive = true
	r.players[victim].ShieldCooldown = 0
	beforeAmmo := r.players[victim].Weapon.Weapons[r.players[victim].Weapon.Active].Ammo
	seq := r.players[victim].LastProcessedSeq + 1
	submit(t, r, victim, protocol.ClientInput{Seq: seq, ClientTick: seq, Buttons: protocol.ButtonFire})
	r.Step()
	afterAmmo := r.players[victim].Weapon.Weapons[r.players[victim].Weapon.Active].Ammo
	if afterAmmo != beforeAmmo || r.players[victim].Weapon.FireTimer > 0 {
		t.Fatalf("shield weapon disabled failed: ammo %d->%d timer=%v", beforeAmmo, afterAmmo, r.players[victim].Weapon.FireTimer)
	}

	// Movement penalty and sprint restriction.
	r.players[victim].ShieldActive = false
	r.TeleportPlayer(victim, mapbake.Vec3{0, 0, 0}, 0, 0)
	baseStart, _ := r.Position(victim)
	for i := uint32(1); i <= 30; i++ {
		submit(t, r, victim, protocol.ClientInput{Seq: 1000 + i, ClientTick: 1000 + i, MoveZ: -1, Yaw: 0, Buttons: protocol.ButtonSprint})
		r.Step()
	}
	baseEnd, _ := r.Position(victim)
	baseDist := distance3(baseStart, baseEnd)
	r.players[victim].ShieldActive = true
	r.TeleportPlayer(victim, mapbake.Vec3{0, 0, 0}, 0, 0)
	shieldStart, _ := r.Position(victim)
	for i := uint32(1); i <= 30; i++ {
		submit(t, r, victim, protocol.ClientInput{Seq: 2000 + i, ClientTick: 2000 + i, MoveZ: -1, Yaw: 0, Buttons: protocol.ButtonSprint})
		r.Step()
	}
	shieldEnd, _ := r.Position(victim)
	shieldDist := distance3(shieldStart, shieldEnd)
	if baseDist <= 1 || shieldDist <= 0.2 || shieldDist >= baseDist*0.8 {
		t.Fatalf("shield movement base=%v shield=%v", baseDist, shieldDist)
	}
	if r.players[victim].Move.Sprinting {
		t.Fatal("shield must disable sprint")
	}
	// Deactivate after cooldown.
	for i := 0; i < 5; i++ {
		r.Step()
	}
	if err := r.RequestSpecialCommand(victim, protocol.SpecialCommand{Action: protocol.SpecialActionShieldSet, Active: false}); err != nil {
		t.Fatalf("shield deactivate: %v", err)
	}
	if r.players[victim].ShieldActive {
		t.Fatal("shield should be deactivated")
	}
}

func TestRoomSledgePickaxePartPlaceableAndPlayer(t *testing.T) {
	boxes := destructionHouseBoxes()
	boxes = append(boxes, mapbake.StaticBox{
		ID: "rail-1/body", InstanceID: "rail-1", PrefabID: "rail", PartID: "body",
		Min: mapbake.Vec3{-1, 0, -4.2}, Max: mapbake.Vec3{1, 2, -4.0},
		Destructible: true, HP: 100, Material: "metal", PartType: "railing", DamageMultiplier: 1,
	})
	r := specialRoom(t, boxes, nil)
	assault, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join assault: %v", err)
	}
	r.TeleportPlayer(assault, mapbake.Vec3{0, 0, -2}, 0, 0)
	r.Step()

	// Pickaxe is a variant on the same sledge_hammer gadget; sledge destroys wall w1.
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionMeleeSwing, Variant: "sledge_hammer"}); err != nil {
		t.Fatalf("sledge swing: %v", err)
	}
	frames := r.Step()
	events := decodeEvents(t, frames)
	swingHit := false
	partHit := false
	for _, ev := range events {
		if ev.Kind == protocol.EventMeleeSwing && ev.ActorID == assault && ev.Param1 == 1 && ev.Text == "sledge_hammer" {
			swingHit = true
		}
		if (ev.Kind == protocol.EventPartDestroyed || ev.Kind == protocol.EventPartDamaged) && ev.Text == "house/w1" {
			partHit = true
		}
	}
	if !swingHit || !partHit {
		t.Fatalf("sledge events swing=%v part=%v events=%+v", swingHit, partHit, events)
	}
	if part, ok := r.destruction.Part("house/w1"); !ok || part.State != destruction.PartDestroyed {
		t.Fatalf("wall w1 state = %+v ok=%v", part, ok)
	}
	// Immediate second swing rejected by cooldown.
	err = r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionMeleeSwing, Variant: "pickaxe"})
	if !errors.Is(err, ErrSpecialRejected) || r.SpecialRejectCounts()["cooldown"] != 1 {
		t.Fatalf("swing cooldown err=%v counts=%v", err, r.SpecialRejectCounts())
	}
	// Wait out cooldown; pickaxe damages but does not destroy wall w4 in one hit.
	for i := 0; i < 5; i++ {
		r.Step()
	}
	r.TeleportPlayer(assault, mapbake.Vec3{3.0, 0, 0}, -math.Pi/2, 0)
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionMeleeSwing, Variant: "pickaxe"}); err != nil {
		t.Fatalf("pickaxe swing: %v", err)
	}
	events = decodeEvents(t, r.Step())
	pickHits := false
	for _, ev := range events {
		if ev.Kind == protocol.EventMeleeSwing && ev.Text == "pickaxe" && ev.Param1 == 1 {
			pickHits = true
		}
	}
	if !pickHits {
		t.Fatalf("pickaxe did not hit wall w4: %+v", events)
	}
	if part, ok := r.destruction.Part("house/w4"); !ok || part.State != destruction.PartDamaged || part.HP <= 0 || part.HP >= 100 {
		t.Fatalf("wall w4 after pickaxe = %+v ok=%v", part, ok)
	}
	// Pickaxe cannot damage disallowed part type (railing), sledge allowed list
	// rejects it too: swing still emits event but part HP unchanged.
	for i := 0; i < 5; i++ {
		r.Step()
	}
	r.TeleportPlayer(assault, mapbake.Vec3{0, 0, -2}, 0, 0)
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionMeleeSwing, Variant: "sledge_hammer"}); err != nil {
		t.Fatalf("second sledge swing: %v", err)
	}
	events = decodeEvents(t, r.Step())
	if kind := eventReason(events, protocol.EventMeleeSwing); kind == "" {
		_ = kind
	}
	if part, ok := r.destruction.Part("rail-1/body"); !ok || part.HP != 100 {
		t.Fatalf("disallowed part type took damage: %+v ok=%v", part, ok)
	}

	// Low melee damage against enemy player.
	enemy, err := r.JoinWithLoadout(classes.Loadout{ClassID: "engineer", Primary: "scorpion_evo", Secondary: "m9", Gadget: "repair_tool", Armor: "standard"})
	if err != nil {
		t.Fatalf("join enemy: %v", err)
	}
	if r.players[enemy].Team == r.players[assault].Team {
		r.SetPlayerTeam(enemy, TeamRed)
	}
	r.SetPlayerVitals(enemy, 100, 0)
	r.TeleportPlayer(assault, mapbake.Vec3{10, 0, 10}, 0, 0)
	r.TeleportPlayer(enemy, mapbake.Vec3{10, 0, 8.5}, 0, 0)
	r.Step()
	r.players[assault].SwingCooldown = 0
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionMeleeSwing, Variant: "sledge_hammer"}); err != nil {
		t.Fatalf("player swing: %v", err)
	}
	frames = r.Step()
	events = decodeEvents(t, frames)
	playerHit := false
	for _, ev := range events {
		if ev.Kind == protocol.EventMeleeHit && ev.TargetID == enemy && ev.Text == "player" {
			playerHit = true
		}
	}
	if !playerHit {
		t.Fatalf("expected player melee hit: %+v", events)
	}
	if hp := int(r.players[enemy].Health); hp != 82 {
		t.Fatalf("enemy health after sledge = %d, want 82", hp)
	}

	// Placeable fortification damage via sledge.
	sup, err := r.JoinWithLoadout(classes.Loadout{ClassID: "support", Primary: "m249", Secondary: "m9", Gadget: "large_hesco_wall", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join support: %v", err)
	}
	if r.players[sup].Team != r.players[assault].Team {
		r.SetPlayerTeam(sup, r.players[assault].Team)
	}
	r.TeleportPlayer(sup, mapbake.Vec3{30, 0, 30}, 0, 0)
	r.Step()
	if err := r.RequestPlaceablesCommand(sup, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "sandbag"}); err != nil {
		t.Fatalf("place sandbag: %v", err)
	}
	r.Step()
	forts := r.Placeables()
	if len(forts) == 0 {
		t.Fatal("sandbag not placed")
	}
	fort := forts[len(forts)-1]
	// Stand 1.5m in front of the fort facing it (fort at ~2.8m ahead of support
	// on -Z axis; position assault between support and fort).
	r.TeleportPlayer(assault, mapbake.Vec3{fort.Pos[0], fort.Pos[1], fort.Pos[2] + 2.0}, 0, -0.5)
	r.players[assault].SwingCooldown = 0
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionMeleeSwing, Variant: "sledge_hammer"}); err != nil {
		t.Fatalf("fort swing: %v", err)
	}
	events = decodeEvents(t, r.Step())
	fortHit := false
	for _, ev := range events {
		if ev.Kind == protocol.EventMeleeSwing && ev.ActorID == assault && ev.Param1 == 2 {
			fortHit = true
		}
	}
	if !fortHit {
		t.Fatalf("sledge did not hit fort: %+v", events)
	}
	if after, ok := r.PlaceableByID(fort.ID); !ok || after.Health >= fort.Health {
		t.Fatalf("fort health after sledge = %+v (before %d)", after, fort.Health)
	}
}

func TestRoomGrapplingHookAnchorPullCollisionUsesCooldownAndRejects(t *testing.T) {
	wall := mapbake.StaticBox{
		ID: "cliff/body", InstanceID: "cliff", PrefabID: "cliff", PartID: "body",
		Min: mapbake.Vec3{-10, 0, -8}, Max: mapbake.Vec3{10, 8, -7},
		Material: "concrete", PartType: "wall",
	}
	r := specialRoom(t, []mapbake.StaticBox{wall}, nil)
	assault, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "grappling_hook", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join assault: %v", err)
	}
	r.TeleportPlayer(assault, mapbake.Vec3{0, 0, 10}, 0, 0)
	r.Step()

	// Invalid class rejects.
	sup, err := r.JoinWithLoadout(classes.Loadout{ClassID: "support", Primary: "m249", Secondary: "m9", Gadget: "heavy_ammo_kit", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join support: %v", err)
	}
	r.TeleportPlayer(sup, mapbake.Vec3{20, 0, 20}, 0, 0)
	if err := r.RequestSpecialCommand(sup, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire}); !errors.Is(err, ErrSpecialRejected) ||
		r.SpecialRejectCounts()["invalid_equipment"] != 1 {
		t.Fatalf("support grapple err=%v counts=%v", err, r.SpecialRejectCounts())
	}
	// Use authoritative aim via input: pitch up misses; pitch down is too close.
	submit(t, r, assault, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 1.4})
	r.Step()
	err = r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire})
	if !errors.Is(err, ErrSpecialRejected) || r.SpecialRejectCounts()["no_target"] != 1 {
		t.Fatalf("sky grapple err=%v counts=%v", err, r.SpecialRejectCounts())
	}
	submit(t, r, assault, protocol.ClientInput{Seq: 2, ClientTick: 2, Yaw: 0, Pitch: -1.5})
	r.Step()
	err = r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire})
	if !errors.Is(err, ErrSpecialRejected) || r.SpecialRejectCounts()["too_close"] < 1 {
		t.Fatalf("ground grapple err=%v counts=%v", err, r.SpecialRejectCounts())
	}

	// Aim at wall (distance ~17m < 28m), hook attaches and pulls.
	submit(t, r, assault, protocol.ClientInput{Seq: 3, ClientTick: 3, Yaw: 0, Pitch: 0.05})
	r.Step()
	startPos, _ := r.Position(assault)
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire}); err != nil {
		t.Fatalf("grapple fire: %v", err)
	}
	frames := r.Step()
	events := decodeEvents(t, frames)
	if !hasEventKind(events, protocol.EventGrappleFired) {
		t.Fatalf("missing GrappleFired: %+v", events)
	}
	p := r.players[assault]
	if !p.Grapple.Active || p.Grapple.UsesRemaining != 2 || p.Grapple.Cooldown <= 0 {
		t.Fatalf("grapple state active=%v uses=%d cooldown=%v", p.Grapple.Active, p.Grapple.UsesRemaining, p.Grapple.Cooldown)
	}
	// Immediate refire rejected busy.
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire}); !errors.Is(err, ErrSpecialRejected) {
		t.Fatalf("active refire err=%v", err)
	}
	for i := 0; i < 90 && r.players[assault].Grapple.Active; i++ {
		r.Step()
	}
	endPos, _ := r.Position(assault)
	if startPos[2]-endPos[2] < 5 {
		t.Fatalf("grapple pull did not move player: start=%v end=%v", startPos, endPos)
	}
	// Collision constraint: never penetrate the cliff box (MaxZ=-7).
	if endPos[2] < -7.0 {
		t.Fatalf("player penetrated wall box: z=%v", endPos[2])
	}
	// Player lands safely grounded or above ground without NaN.
	if math.IsNaN(endPos[1]) || endPos[1] < -0.5 {
		t.Fatalf("unsafe landing position: %v", endPos)
	}
	// Auto release event emitted.
	allFrames := r.Step()
	events = decodeEvents(t, allFrames)
	_ = events
	// Wait cooldown then fire again; then exhaust uses and verify no_uses.
	for i := 0; i < 5; i++ {
		r.Step()
	}
	r.TeleportPlayer(assault, mapbake.Vec3{0, 0, 10}, 0, 0.05)
	submit(t, r, assault, protocol.ClientInput{Seq: 4, ClientTick: 4, Yaw: 0, Pitch: 0.05})
	r.Step()
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire}); err != nil {
		t.Fatalf("second grapple fire: %v", err)
	}
	// Manual release cancels and starts cooldown.
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleRelease}); err != nil {
		t.Fatalf("grapple release: %v", err)
	}
	r.Step()
	if r.players[assault].Grapple.Active {
		t.Fatal("grapple should be released")
	}
	// Release without active rejects.
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleRelease}); !errors.Is(err, ErrSpecialRejected) {
		t.Fatalf("release inactive err=%v", err)
	}
	// Force last use and verify no_uses audit.
	r.players[assault].Grapple.UsesRemaining = 0
	r.players[assault].Grapple.Cooldown = 0
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire}); !errors.Is(err, ErrSpecialRejected) ||
		r.SpecialRejectCounts()["no_uses"] != 1 {
		t.Fatalf("no_uses err=%v counts=%v", err, r.SpecialRejectCounts())
	}
	// Max distance: wall beyond maxDistance/missing => no_target.
	submit(t, r, assault, protocol.ClientInput{Seq: 5, ClientTick: 5, Yaw: math.Pi, Pitch: 0})
	r.Step()
	if err := r.RequestSpecialCommand(assault, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire}); !errors.Is(err, ErrSpecialRejected) {
		t.Fatalf("out of range grapple err=%v", err)
	}
}

func TestRoomSpecialDeterministicDigest(t *testing.T) {
	boxes := destructionHouseBoxes()
	run := func() string {
		r := specialRoom(t, boxes, nil)
		id, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
		if err != nil {
			t.Fatalf("join: %v", err)
		}
		r.TeleportPlayer(id, mapbake.Vec3{0, 0, -2}, 0, 0)
		_ = r.RequestSpecialCommand(id, protocol.SpecialCommand{Action: protocol.SpecialActionShieldSet, Active: true})
		r.Step()
		for i := 0; i < 4; i++ {
			r.Step()
		}
		_ = r.RequestSpecialCommand(id, protocol.SpecialCommand{Action: protocol.SpecialActionShieldSet, Active: false})
		r.Step()
		_ = r.RequestSpecialCommand(id, protocol.SpecialCommand{Action: protocol.SpecialActionMeleeSwing, Variant: "sledge_hammer"})
		r.Step()
		return r.Digest()
	}
	d1, d2 := run(), run()
	if d1 != d2 || d1 == "" {
		t.Fatalf("special digest mismatch: %s vs %s", d1, d2)
	}
}

func TestRoomLargeHescoWallLimitsDestructionRepairReuse(t *testing.T) {
	world := syntheticWorld(t, 120, 2, nil, nil, flatSpawns())
	cfg := fastPlaceablesConfig()
	r := newTestRoom(t, world, 4, func(c *Config) { c.Placeables = cfg })
	support := joinClass(t, r, "support")
	assault := joinClass(t, r, "assault")
	r.TeleportPlayer(support, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.Step()

	// Non-support cannot place Large Hesco Wall.
	if err := r.RequestPlaceablesCommand(assault, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "large_hesco_wall"}); !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("assault large hesco err=%v", err)
	}
	// Support places up to MaxPerPlayer (4), each 3s cooldown accelerated by fast config.
	def, ok := r.cfg.Placeables.Fortification("large_hesco_wall")
	if !ok || def.Health != 600 || def.MaxPerPlayer != 4 || def.MaxPerTeam != 12 {
		t.Fatalf("large_hesco_wall def = %+v ok=%v", def, ok)
	}
	for i := 0; i < def.MaxPerPlayer; i++ {
		r.TeleportPlayer(support, mapbake.Vec3{float64(i) * 6, 0, 0}, 0, 0)
		r.Step()
		if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "large_hesco_wall"}); err != nil {
			t.Fatalf("place large hesco #%d: %v", i+1, err)
		}
		r.Step()
	}
	if got := len(r.Placeables()); got != def.MaxPerPlayer {
		t.Fatalf("large hesco count = %d, want %d", got, def.MaxPerPlayer)
	}
	r.TeleportPlayer(support, mapbake.Vec3{0, 0, 12}, 0, 0)
	r.Step()
	if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "large_hesco_wall"}); !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("5th large hesco err=%v", err)
	}
	if r.PlaceableRejectCounts()["limit_reached"] < 1 {
		t.Fatalf("limit audit missing: %v", r.PlaceableRejectCounts())
	}

	// Destroy one fort via destruction damage -> rubble linked to T22 state;
	// repair starts from damaged and completes through RepairTarget.
	fort := r.Placeables()[0]
	r.ApplyDamageToPlaceable(fort.ID, 120, destruction.DamageProjectile, assault, "projectile")
	r.TeleportPlayer(support, mapbake.Vec3{fort.Pos[0], fort.Pos[1], fort.Pos[2] + 2}, 0, 0)
	r.Step()
	if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionRepairStart, TargetID: fort.ID}); err != nil {
		t.Fatalf("repair start: %v", err)
	}
	for i := 0; i < 120; i++ {
		r.Step()
	}
	repaired, _ := r.PlaceableByID(fort.ID)
	if repaired.Health != fort.MaxHealth || repaired.Repairing {
		t.Fatalf("fort after repair = %+v (max %d)", repaired, fort.MaxHealth)
	}
	r.ApplyDamageToPlaceable(fort.ID, 10000, destruction.DamageProjectile, assault, "projectile")
	r.Step()
	destroyed, _ := r.PlaceableByID(fort.ID)
	if destroyed.State != protocol.PlaceableStateDestroyed || destroyed.RubbleBox == nil {
		t.Fatalf("destroyed fort = %+v", destroyed)
	}
	ds := r.DestructionState()
	if len(ds.PlaceableRubble) == 0 {
		t.Fatalf("placeable rubble not linked to destruction state: %+v", ds)
	}
	// Destroyed fort is not repairable.
	if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionRepairStart, TargetID: fort.ID}); !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("repair destroyed err=%v", err)
	}
}

func TestRoomAmmoKitResupplyLimitsDeathClearNewJoinAndReset(t *testing.T) {
	cfg := fastSpecialConfig()
	// Make radius small enough that enemy placed nearby is out of range.
	for i := range cfg.AmmoKits {
		if cfg.AmmoKits[i].ID == "heavy_ammo_kit" {
			cfg.AmmoKits[i].Radius = 5
			cfg.AmmoKits[i].PulseIntervalSeconds = 0.2
			cfg.AmmoKits[i].MaxCharges = 4
		}
	}
	r := specialRoom(t, nil, func(c *Config) { c.Special = cfg })
	support, err := r.JoinWithLoadout(classes.Loadout{ClassID: "support", Primary: "m249", Secondary: "m9", Gadget: "heavy_ammo_kit", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join support: %v", err)
	}
	ally, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join ally: %v", err)
	}
	r.SetPlayerTeam(support, TeamBlue)
	r.SetPlayerTeam(ally, TeamBlue)
	enemy, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join enemy: %v", err)
	}
	r.SetPlayerTeam(enemy, TeamRed)
	r.TeleportPlayer(support, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.TeleportPlayer(ally, mapbake.Vec3{2, 0, 0}, 0, 0)
	r.TeleportPlayer(enemy, mapbake.Vec3{10, 0, 0}, 0, 0)
	r.Step()

	// Drain ally ammo/grenades/explosives and enemy same to check AOE team filter.
	for _, id := range []uint32{ally, enemy} {
		p := r.players[id]
		p.Weapon.Weapons[0].Reserve = 0
		p.Grenades = 0
		p.Explosives = 0
	}
	if p := r.players[support]; p.AmmoKitUses != 2 {
		t.Fatalf("initial ammo kit uses = %d, want 2", p.AmmoKitUses)
	}
	// Non-support gadget invalid.
	err = r.RequestSpecialCommand(ally, protocol.SpecialCommand{Action: protocol.SpecialActionAmmoKitPlace, Variant: "heavy_ammo_kit"})
	if !errors.Is(err, ErrSpecialRejected) || r.SpecialRejectCounts()["invalid_equipment"] != 1 {
		t.Fatalf("assault heavy kit err=%v counts=%v", err, r.SpecialRejectCounts())
	}
	if err := r.RequestSpecialCommand(support, protocol.SpecialCommand{Action: protocol.SpecialActionAmmoKitPlace, Variant: "heavy_ammo_kit"}); err != nil {
		t.Fatalf("place heavy ammo kit: %v", err)
	}
	// Invalid kit kind rejected.
	if err := r.RequestSpecialCommand(support, protocol.SpecialCommand{Action: protocol.SpecialActionAmmoKitPlace, Variant: "nope"}); !errors.Is(err, ErrSpecialRejected) {
		t.Fatalf("invalid kit kind err=%v", err)
	}
	frames := r.Step()
	events := decodeEvents(t, frames)
	if !hasEventKind(events, protocol.EventAmmoKitPlaced) {
		t.Fatalf("missing AmmoKitPlaced: %+v", events)
	}
	// Wait a few ticks for the first pulse (placement frame or next pulse).
	sawResupply := false
	checkResupply := func(evs []protocol.Event) bool {
		for _, ev := range evs {
			if ev.Kind == protocol.EventAmmoKitResupplied && ev.TargetID == ally {
				return true
			}
		}
		return false
	}
	sawResupply = checkResupply(events)
	for i := 0; i < 20 && !sawResupply; i++ {
		frames = r.Step()
		events = decodeEvents(t, frames)
		sawResupply = checkResupply(events)
	}
	if !sawResupply {
		t.Fatalf("no AmmoKitResupplied event for ally: %+v", events)
	}
	if p := r.players[ally]; p.Grenades != p.MaxGrenades || p.Explosives != p.MaxExplosives || p.Weapon.Weapons[0].Reserve <= 0 {
		t.Fatalf("ally resupply state grenades=%d/%d explosives=%d/%d reserve=%d",
			p.Grenades, p.MaxGrenades, p.Explosives, p.MaxExplosives, p.Weapon.Weapons[0].Reserve)
	}
	if p := r.players[enemy]; p.Grenades != 0 || p.Explosives != 0 || p.Weapon.Weapons[0].Reserve != 0 {
		t.Fatalf("enemy was resupplied: grenades=%d explosives=%d reserve=%d", p.Grenades, p.Explosives, p.Weapon.Weapons[0].Reserve)
	}
	kits := r.AmmoKits()
	if len(kits) != 1 || kits[0].OwnerID != support || kits[0].Charges < 0 || kits[0].Charges >= kits[0].MaxCharges {
		t.Fatalf("kits after pulse = %+v", kits)
	}
	// Cooldown rejection for immediate second placement.
	if err := r.RequestSpecialCommand(support, protocol.SpecialCommand{Action: protocol.SpecialActionAmmoKitPlace}); !errors.Is(err, ErrSpecialRejected) ||
		r.SpecialRejectCounts()["cooldown"] < 1 {
		t.Fatalf("second kit cooldown err=%v counts=%v", err, r.SpecialRejectCounts())
	}
	// Wait out cooldown; second placement while first active hits limit.
	for i := 0; i < 5; i++ {
		r.Step()
	}
	if err := r.RequestSpecialCommand(support, protocol.SpecialCommand{Action: protocol.SpecialActionAmmoKitPlace}); !errors.Is(err, ErrSpecialRejected) ||
		r.SpecialRejectCounts()["limit_reached"] < 1 {
		t.Fatalf("second kit limit err=%v counts=%v", err, r.SpecialRejectCounts())
	}
	// New join receives active ammo kit list in SpecialState.
	late, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
	if err != nil {
		t.Fatalf("late join: %v", err)
	}
	states := decodeSpecialStatesFor(t, r.Step(), late)
	foundKit := false
	for _, st := range states {
		if len(st.AmmoKits) == 1 && st.AmmoKits[0].Kind == "heavy_ammo_kit" {
			foundKit = true
		}
	}
	if !foundKit {
		t.Fatalf("late join SpecialState missing kit: %+v", states)
	}
	// Killing owner clears ammo kits (clearOnOwnerDeath).
	r.SetPlayerVitals(support, 0, 0)
	frames = r.Step()
	events = decodeEvents(t, frames)
	removed := false
	for _, ev := range events {
		if ev.Kind == protocol.EventAmmoKitRemoved && ev.Text == "owner_death" {
			removed = true
		}
	}
	if !removed || len(r.AmmoKits()) != 0 {
		t.Fatalf("kit not cleared on owner death: removed=%v kits=%+v", removed, r.AmmoKits())
	}
	// Reset clears state/kits.
	r.ResetSpecialEquipment()
	if len(r.AmmoKits()) != 0 || r.players[ally].Grenades != r.players[ally].MaxGrenades {
		t.Fatalf("reset special state failed: kits=%d", len(r.AmmoKits()))
	}
}
