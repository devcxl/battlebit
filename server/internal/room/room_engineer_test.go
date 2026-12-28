package room

import (
	"errors"
	"testing"

	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

func engineerLoadout(gadget string) classes.Loadout {
	return classes.Loadout{
		ClassID: "engineer", Primary: "scorpion_evo", Secondary: "m9",
		Gadget: gadget, Armor: "standard",
	}
}

func joinEngineer(t *testing.T, r *Room, gadget string) uint32 {
	t.Helper()
	id, err := r.JoinWithLoadout(engineerLoadout(gadget))
	if err != nil {
		t.Fatalf("join engineer gadget=%s: %v", gadget, err)
	}
	return id
}

func joinAssault(t *testing.T, r *Room) uint32 {
	t.Helper()
	id, err := r.JoinWithLoadout(classes.Loadout{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9",
		Gadget: "sledge_hammer", Armor: "heavy",
	})
	if err != nil {
		t.Fatalf("join assault: %v", err)
	}
	return id
}

func vehicleDefsWithAPC() func(*Config) {
	defs := vehicles.DefaultDefs()
	apc := defs["apc"]
	apc.Implemented = true
	return func(c *Config) { c.Vehicles.Defs = map[string]vehicles.Def{"apc": apc} }
}

func explodeAt(t *testing.T, r *Room, ownerID uint32, team uint8, variantID string, center mapbake.Vec3) []protocol.Event {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	before := len(r.pendingEvents)
	r.explodeRPGLocked(ownerID, team, variantID, center)
	return append([]protocol.Event(nil), r.pendingEvents[before:]...)
}

func TestEngineerRPGDamageMatrixVariantsTargets(t *testing.T) {
	type expected struct {
		player    int
		structure int
		vehicleL  int
		vehicleH  int
	}
	want := map[string]expected{
		"heat":   {player: 85, structure: 180, vehicleL: 160, vehicleH: 128},
		"frag":   {player: 150, structure: 120, vehicleL: 33, vehicleH: 8},
		"tandem": {player: 60, structure: 160, vehicleL: 220, vehicleH: 264},
	}
	for _, variantID := range []string{"heat", "frag", "tandem"} {
		t.Run(variantID, func(t *testing.T) {
			wall := destructionWallBox("test-wall", "body", "concrete",
				mapbake.Vec3{179, 0, -5}, mapbake.Vec3{181, 3, 5}, 1000, true, false)
			spawns := []mapbake.VehicleSpawn{
				{ID: "blue-truck", Team: "blue", Vehicle: "truck", Position: mapbake.Vec3{-40, 0, 0}, YawDeg: 0},
				{ID: "red-truck", Team: "red", Vehicle: "truck", Position: mapbake.Vec3{60, 0, 0}, YawDeg: 0},
				{ID: "red-apc", Team: "red", Vehicle: "apc", Position: mapbake.Vec3{120, 0, 0}, YawDeg: 0},
			}
			world := vehicleTestWorld(t, 400, []mapbake.StaticBox{wall}, spawns)
			r := newTestRoom(t, world, 33, vehicleDefsWithAPC())
			shooter := joinEngineer(t, r, "rpg7")
			target, err := r.JoinWithLoadout(classes.Loadout{
				ClassID: "assault", Primary: "m4a1", Secondary: "m9",
				Gadget: "sledge_hammer", Armor: "heavy",
			})
			if err != nil {
				t.Fatalf("join red target: %v", err)
			}
			if !r.TeleportPlayer(target, mapbake.Vec3{0, 0, 0}, 0, 0) {
				t.Fatal("teleport target failed")
			}
			redTruck := findVehicle(t, r, "red-truck")
			redAPC := findVehicle(t, r, "red-apc")
			if redTruck.ArmorClass != vehicles.ArmorLight || redAPC.ArmorClass != vehicles.ArmorHeavy {
				t.Fatalf("armor classes wrong: truck=%s apc=%s", redTruck.ArmorClass, redAPC.ArmorClass)
			}
			wt := want[variantID]

			// Player blast at torso center (distance 0, no LOS occlusion).
			r.SetPlayerVitals(target, 250, 0)
			events := explodeAt(t, r, shooter, TeamBlue, variantID, mapbake.Vec3{0, r.cfg.Move.Height * 0.5, 0})
			if got := 250 - int(r.players[target].Health); got != wt.player {
				t.Fatalf("%s player damage = %d, want %d", variantID, got, wt.player)
			}
			assertEventKind(t, events, protocol.EventRPGExploded)
			assertEventKind(t, events, protocol.EventCombatDamage)
			var exploded protocol.Event
			for _, ev := range events {
				if ev.Kind == protocol.EventRPGExploded {
					exploded = ev
					break
				}
			}
			if exploded.Text != variantID || exploded.Param1 != 200 || exploded.ActorID != shooter {
				t.Fatalf("%s exploded event = %+v", variantID, exploded)
			}

			// Structure part blast (direct center): T21 explosion material table.
			partBefore, ok := r.destruction.Part("test-wall/body")
			if !ok {
				t.Fatal("missing destructible part")
			}
			events = explodeAt(t, r, shooter, TeamBlue, variantID, destruction.PartCenter(partBefore))
			partAfter, _ := r.destruction.Part("test-wall/body")
			if got := partBefore.HP - partAfter.HP; got != wt.structure {
				t.Fatalf("%s structure damage = %d, want %d", variantID, got, wt.structure)
			}
			assertEventKind(t, events, protocol.EventPartDamaged)

			// Light vehicle (L-Armor) and heavy vehicle (H-Armor) via generic table.
			truckCenter := mapbake.Vec3{60, 2.2 * 0.5, 0}
			events = explodeAt(t, r, shooter, TeamBlue, variantID, truckCenter)
			truck := findVehicle(t, r, "red-truck")
			if got := redTruck.Health - truck.Health; got != wt.vehicleL {
				t.Fatalf("%s L-Armor damage = %d, want %d", variantID, got, wt.vehicleL)
			}
			assertEventKind(t, events, protocol.EventVehicleDamaged)

			apcCenter := mapbake.Vec3{120, 2.6 * 0.5, 0}
			_ = explodeAt(t, r, shooter, TeamBlue, variantID, apcCenter)
			apc := findVehicle(t, r, "red-apc")
			if got := redAPC.Health - apc.Health; got != wt.vehicleH {
				t.Fatalf("%s H-Armor damage = %d, want %d", variantID, got, wt.vehicleH)
			}
		})
	}
}

func assertEventKind(t *testing.T, events []protocol.Event, kind protocol.EventKind) protocol.Event {
	t.Helper()
	for _, ev := range events {
		if ev.Kind == kind {
			return ev
		}
	}
	t.Fatalf("missing event kind %d in %+v", kind, events)
	return protocol.Event{}
}

func TestEngineerRPGProjectileFlightHitAndCooldownAmmo(t *testing.T) {
	spawns := []mapbake.VehicleSpawn{
		{ID: "red-truck", Team: "red", Vehicle: "truck", Position: mapbake.Vec3{0, 0, -35}, YawDeg: 0},
	}
	world := vehicleTestWorld(t, 300, nil, spawns)
	r := newTestRoom(t, world, 41, nil)
	shooter := joinEngineer(t, r, "rpg7")
	if !r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 0}, 0, 0) {
		t.Fatal("teleport failed")
	}
	// Aim slightly up so the rocket flies at vehicle hull height.
	submit(t, r, shooter, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonUseGadget})
	var frames []Outbound
	var shot *protocol.Event
	for i := 0; i < 120; i++ {
		frames = append(frames, r.Step()...)
		events := decodeEvents(t, frames)
		for idx := range events {
			if events[idx].Kind == protocol.EventShotFired && shot == nil {
				ev := events[idx]
				shot = &ev
			}
		}
		if len(r.RPGProjectileAudit()) == 0 && shot != nil {
			break
		}
		frames = nil
	}
	if shot == nil || shot.Param1 != 200 || shot.Value != 110 {
		t.Fatalf("RPG ShotFired event = %+v", shot)
	}
	events := decodeEvents(t, frames)
	if len(r.RPGProjectileAudit()) != 0 {
		t.Fatal("projectile should have exploded")
	}
	var exploded *protocol.Event
	var damaged *protocol.Event
	for i := range events {
		switch events[i].Kind {
		case protocol.EventRPGExploded:
			exploded = &events[i]
		case protocol.EventVehicleDamaged:
			damaged = &events[i]
		}
	}
	if exploded == nil || exploded.Text != "heat" || exploded.Param2 != 0 {
		t.Fatalf("RPG exploded event = %+v", exploded)
	}
	if damaged == nil || damaged.Text != "rpg_heat" || damaged.TargetID != 1 {
		t.Fatalf("vehicle damaged event = %+v", damaged)
	}
	truck := findVehicle(t, r, "red-truck")
	if truck.Health >= 300 {
		t.Fatalf("truck health did not drop: %+v", truck)
	}
	st, ok := r.ToolStateForPlayer(shooter)
	if !ok || st.Variant != "heat" || len(st.Variants) != 3 {
		t.Fatalf("tool state = %+v ok=%v", st, ok)
	}
	for _, v := range st.Variants {
		if v.ID == "heat" && (v.Ammo != 0 || v.Reserve != 5) {
			t.Fatalf("heat ammo after fire = %+v, want 0/5", v)
		}
		if v.ID == "tandem" && (v.Ammo != 1 || v.Reserve != 2) {
			t.Fatalf("tandem ammo = %+v, want 1/2", v)
		}
	}

	// Rapid second fire press inside cooldown is rejected and audited.
	submit(t, r, shooter, protocol.ClientInput{Seq: 2, ClientTick: 2, Yaw: 0, Pitch: 0})
	r.Step()
	submit(t, r, shooter, protocol.ClientInput{Seq: 3, ClientTick: 3, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonUseGadget})
	frames = r.Step()
	events = decodeEvents(t, frames)
	var denied *protocol.Event
	for i := range events {
		if events[i].Kind == protocol.EventToolDenied {
			denied = &events[i]
		}
	}
	if denied == nil || denied.Text != ToolRejectCooldown {
		t.Fatalf("expected cooldown denial event, got %+v", events)
	}
	if r.ToolRejectCounts()[ToolRejectCooldown] < 1 {
		t.Fatalf("cooldown reject not audited: %+v", r.ToolRejectCounts())
	}
	// Variant switch during cooldown is rejected.
	if err := r.RequestToolCommand(shooter, protocol.ToolCommand{Action: protocol.ToolActionSelectVariant, Variant: "tandem"}); err == nil {
		t.Fatal("expected variant switch cooldown rejection")
	} else if !errors.Is(err, ErrToolRejected) {
		t.Fatalf("error = %v, want ErrToolRejected", err)
	}
	// Wait out fire cooldown, reload, verify reload started/finished and ammo.
	for i := 0; i < 70; i++ {
		r.Step()
	}
	submit(t, r, shooter, protocol.ClientInput{Seq: 4, ClientTick: 4, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonReload})
	frames = r.Step()
	assertEventKind(t, decodeEvents(t, frames), protocol.EventReloadStarted)
	submit(t, r, shooter, protocol.ClientInput{Seq: 5, ClientTick: 5, Yaw: 0, Pitch: 0})
	var reloadEvents []protocol.Event
	for i := 0; i < 200; i++ {
		reloadEvents = append(reloadEvents, decodeEvents(t, r.Step())...)
	}
	assertEventKind(t, reloadEvents, protocol.EventReloadFinished)
	st, _ = r.ToolStateForPlayer(shooter)
	for _, v := range st.Variants {
		if v.ID == "heat" && (v.Ammo != 1 || v.Reserve != 4) {
			t.Fatalf("heat ammo after reload = %+v, want 1/4", v)
		}
	}
}

func TestEngineerToolCommandRejectsInvalidInputs(t *testing.T) {
	world := vehicleTestWorld(t, 300, nil, []mapbake.VehicleSpawn{
		{ID: "blue-truck", Team: "blue", Vehicle: "truck", Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0},
	})
	r := newTestRoom(t, world, 51, nil)
	rpg := joinEngineer(t, r, "rpg7")
	repair := joinEngineer(t, r, "repair_tool")
	assault := joinAssault(t, r)
	if !r.TeleportPlayer(rpg, mapbake.Vec3{0, 0, 0}, 0, 0) ||
		!r.TeleportPlayer(repair, mapbake.Vec3{0, 0, 0}, 0, 0) ||
		!r.TeleportPlayer(assault, mapbake.Vec3{0, 0, 0}, 0, 0) {
		t.Fatal("teleport failed")
	}
	// Unknown variant -> invalid_ammo.
	if err := r.RequestToolCommand(rpg, protocol.ToolCommand{Action: protocol.ToolActionSelectVariant, Variant: "nuke"}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("unknown variant error = %v", err)
	}
	if r.ToolRejectCounts()[ToolRejectInvalidAmmo] != 1 {
		t.Fatalf("invalid_ammo audit = %+v", r.ToolRejectCounts())
	}
	// Non-RPG gadget/class -> invalid_equipment.
	if err := r.RequestToolCommand(repair, protocol.ToolCommand{Action: protocol.ToolActionSelectVariant, Variant: "heat"}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("repair tool select error = %v", err)
	}
	if err := r.RequestToolCommand(assault, protocol.ToolCommand{Action: protocol.ToolActionSelectVariant, Variant: "heat"}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("assault select error = %v", err)
	}
	if err := r.RequestToolCommand(rpg, protocol.ToolCommand{Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: 1}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("rpg repair error = %v", err)
	}
	if r.ToolRejectCounts()[ToolRejectInvalidEquip] < 3 {
		t.Fatalf("invalid_equipment audit = %+v", r.ToolRejectCounts())
	}
	// Invalid action / dead players rejected.
	if err := r.RequestToolCommand(rpg, protocol.ToolCommand{Action: 9}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("invalid action error = %v", err)
	}
	if r.ToolRejectCounts()[ToolRejectInvalidAction] != 1 {
		t.Fatalf("invalid_action audit = %+v", r.ToolRejectCounts())
	}
	// Valid select then immediate second select rejected cooldown.
	if err := r.RequestToolCommand(rpg, protocol.ToolCommand{Action: protocol.ToolActionSelectVariant, Variant: "frag"}); err != nil {
		t.Fatalf("select frag: %v", err)
	}
	before := r.ToolRejectCounts()[ToolRejectCooldown]
	if err := r.RequestToolCommand(rpg, protocol.ToolCommand{Action: protocol.ToolActionSelectVariant, Variant: "tandem"}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("switch during cooldown error = %v", err)
	}
	if r.ToolRejectCounts()[ToolRejectCooldown] != before+1 {
		t.Fatal("cooldown reject not counted")
	}
	// ToolState reports accepted=false+reason after rejection.
	st, ok := r.ToolStateForPlayer(rpg)
	if !ok || st.Accepted || st.Reason != ToolRejectCooldown {
		t.Fatalf("rejected tool state = %+v", st)
	}
	// Dead player rejected.
	r.SetPlayerVitals(rpg, 0, 0)
	if err := r.RequestToolCommand(rpg, protocol.ToolCommand{Action: protocol.ToolActionSelectVariant, Variant: "heat"}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("dead select error = %v", err)
	}
	if r.ToolRejectCounts()[ToolRejectDead] != 1 {
		t.Fatalf("dead audit = %+v", r.ToolRejectCounts())
	}
	if len(r.ToolRejectLog()) < 6 {
		t.Fatalf("reject log len = %d", len(r.ToolRejectLog()))
	}
}

func TestEngineerRepairToolValidatesAndHealsVehiclesAndStructure(t *testing.T) {
	boxes := []mapbake.StaticBox{
		destructionWallBox("repair-wall", "body", "concrete",
			mapbake.Vec3{8, 0, -12}, mapbake.Vec3{12, 3, -8}, 1000, true, false),
		destructionWallBox("broken", "body", "concrete",
			mapbake.Vec3{14, 0, -12}, mapbake.Vec3{16, 3, -8}, 50, true, false),
	}
	spawns := []mapbake.VehicleSpawn{
		{ID: "blue-truck", Team: "blue", Vehicle: "truck", Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0},
		{ID: "red-truck", Team: "red", Vehicle: "truck", Position: mapbake.Vec3{30, 0, 0}, YawDeg: 0},
	}
	world := vehicleTestWorld(t, 300, boxes, spawns)
	r := newTestRoom(t, world, 61, nil)
	engineer := joinEngineer(t, r, "repair_tool")
	redPlayer := joinAssault(t, r)
	assault := joinAssault(t, r)
	rpg := joinEngineer(t, r, "rpg7")
	blueTruck := findVehicle(t, r, "blue-truck")
	redTruck := findVehicle(t, r, "red-truck")
	if !r.TeleportPlayer(engineer, mapbake.Vec3{10, 0, 2.5}, 0, 0) {
		t.Fatal("teleport engineer failed")
	}
	// Damage blue truck to 200/300.
	if res, ok := r.ApplyVehicleDamage(blueTruck.ID, 0, 100, "test"); !ok || res.Health != 200 {
		t.Fatalf("setup vehicle damage = %+v ok=%v", res, ok)
	}
	// Repair success: 60 hp/s * 0.25s interval * 1.5 engineer passive = 23.
	if err := r.RequestToolCommand(engineer, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: blueTruck.ID,
	}); err != nil {
		t.Fatalf("repair vehicle: %v", err)
	}
	if got := findVehicle(t, r, "blue-truck").Health; got != 223 {
		t.Fatalf("health after repair = %d, want 223", got)
	}
	frames := r.Step()
	events := decodeEvents(t, frames)
	ev := assertEventKind(t, events, protocol.EventRepairState)
	if ev.TargetID != blueTruck.ID || ev.Param1 != 223 || ev.Param2 != 300 || ev.Value != 23 {
		t.Fatalf("repair event = %+v", ev)
	}
	// Immediate repeat rejected by interval cooldown.
	if err := r.RequestToolCommand(engineer, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: blueTruck.ID,
	}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("expected repair cooldown rejection, got %v", err)
	}
	if r.ToolRejectCounts()[ToolRejectCooldown] < 1 {
		t.Fatal("repair cooldown not audited")
	}
	// Advance interval ticks and repair repeatedly to full health.
	for i := 0; i < 20; i++ {
		for j := 0; j < 15; j++ {
			r.Step()
		}
		err := r.RequestToolCommand(engineer, protocol.ToolCommand{
			Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: blueTruck.ID,
		})
		if err != nil && errors.Is(err, ErrToolRejected) && r.ToolRejectCounts()[ToolRejectFullHealth] > 0 {
			break
		}
	}
	if got := findVehicle(t, r, "blue-truck").Health; got != 300 {
		t.Fatalf("repaired health = %d, want full 300", got)
	}
	// Full health repair rejected.
	for j := 0; j < 15; j++ {
		r.Step()
	}
	if err := r.RequestToolCommand(engineer, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: blueTruck.ID,
	}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("full health repair error = %v", err)
	}
	if r.ToolRejectCounts()[ToolRejectFullHealth] < 1 {
		t.Fatalf("full_health audit = %+v", r.ToolRejectCounts())
	}
	// Too far target.
	for j := 0; j < 15; j++ {
		r.Step()
	}
	r.TeleportPlayer(engineer, mapbake.Vec3{100, 0, 100}, 0, 0)
	if err := r.RequestToolCommand(engineer, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: blueTruck.ID,
	}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("too far repair error = %v", err)
	}
	if r.ToolRejectCounts()[ToolRejectTooFar] < 1 {
		t.Fatal("too_far not audited")
	}
	// Enemy target rejected.
	r.TeleportPlayer(engineer, mapbake.Vec3{30, 0, 2.5}, 0, 0)
	if err := r.RequestToolCommand(engineer, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: redTruck.ID,
	}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("enemy repair error = %v", err)
	}
	if r.ToolRejectCounts()[ToolRejectEnemyTarget] < 1 {
		t.Fatal("enemy_target not audited")
	}
	// Invalid target id.
	if err := r.RequestToolCommand(engineer, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: 999,
	}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("invalid target error = %v", err)
	}
	// Non-engineer / wrong gadget -> invalid_equipment.
	if err := r.RequestToolCommand(assault, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: blueTruck.ID,
	}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("assault repair error = %v", err)
	}
	if err := r.RequestToolCommand(rpg, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: blueTruck.ID,
	}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("rpg repair error = %v", err)
	}
	// Structure repair via generic RepairTarget interface (T21 part).
	r.TeleportPlayer(engineer, mapbake.Vec3{10, 0, -6}, 0, 0)
	damageEvents := r.ApplyDamageToPart("repair-wall/body", 60, destruction.DamageProjectile, 0)
	assertEventKind(t, damageEvents, protocol.EventPartDamaged)
	for j := 0; j < 15; j++ {
		r.Step()
	}
	if err := r.RequestToolCommand(engineer, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetStructure, TargetText: "repair-wall/body",
	}); err != nil {
		t.Fatalf("structure repair: %v", err)
	}
	part, _ := r.destruction.Part("repair-wall/body")
	if part.HP != 963 || part.State != destruction.PartDamaged {
		t.Fatalf("part after repair = %+v, want hp 963 damaged", part)
	}
	// Intact structure -> full_health; destroyed -> invalid_target.
	for j := 0; j < 15; j++ {
		r.Step()
	}
	if err := r.RequestToolCommand(engineer, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetStructure, TargetText: "broken/body",
	}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("intact structure repair error = %v", err)
	}
	r.ApplyDamageToPart("broken/body", 90, destruction.DamageProjectile, 0)
	for j := 0; j < 15; j++ {
		r.Step()
	}
	if err := r.RequestToolCommand(engineer, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetStructure, TargetText: "broken/body",
	}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("destroyed structure repair error = %v", err)
	}
	// Dead engineer rejected.
	r.TeleportPlayer(engineer, mapbake.Vec3{10, 0, 2.5}, 0, 0)
	r.SetPlayerVitals(engineer, 0, 0)
	for j := 0; j < 15; j++ {
		r.Step()
	}
	if err := r.RequestToolCommand(engineer, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: blueTruck.ID,
	}); !errors.Is(err, ErrToolRejected) {
		t.Fatalf("dead repair error = %v", err)
	}
	if r.ToolRejectCounts()[ToolRejectDead] < 1 {
		t.Fatal("dead repair not audited")
	}
	_ = redPlayer
}

func TestEngineerRepairToolHeldUseGadgetRepairsNearestVehicle(t *testing.T) {
	world := vehicleTestWorld(t, 300, nil, []mapbake.VehicleSpawn{
		{ID: "blue-truck", Team: "blue", Vehicle: "truck", Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0},
	})
	r := newTestRoom(t, world, 62, nil)
	engineer := joinEngineer(t, r, "repair_tool")
	truck := findVehicle(t, r, "blue-truck")
	r.ApplyVehicleDamage(truck.ID, 0, 100, "test")
	if !r.TeleportPlayer(engineer, mapbake.Vec3{10, 0, 2.5}, 0, 0) {
		t.Fatal("teleport failed")
	}
	submit(t, r, engineer, protocol.ClientInput{Seq: 1, ClientTick: 1, Buttons: protocol.ButtonUseGadget})
	frames := r.Step()
	ev := assertEventKind(t, decodeEvents(t, frames), protocol.EventRepairState)
	if ev.TargetID != truck.ID || ev.Value != 23 {
		t.Fatalf("held repair event = %+v", ev)
	}
	if got := findVehicle(t, r, "blue-truck").Health; got != 223 {
		t.Fatalf("held repair health = %d, want 223", got)
	}
}

func TestEngineerVehicleDamageInterfaceDestroyAndOccupantCleanup(t *testing.T) {
	spawns := []mapbake.VehicleSpawn{
		{ID: "red-truck", Team: "red", Vehicle: "truck", Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0},
		{ID: "red-apc", Team: "red", Vehicle: "apc", Position: mapbake.Vec3{40, 0, 0}, YawDeg: 0},
	}
	world := vehicleTestWorld(t, 300, nil, spawns)
	r := newTestRoom(t, world, 71, vehicleDefsWithAPC())
	player := joinEngineer(t, r, "rpg7")
	truck := findVehicle(t, r, "red-truck")
	apc := findVehicle(t, r, "red-apc")
	if !r.TeleportPlayer(player, mapbake.Vec3{10, 0, 2}, 0, 0) {
		t.Fatal("teleport failed")
	}
	if err := r.RequestVehicleCommand(player, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: truck.ID, Seat: protocol.SeatAuto}); err != nil {
		t.Fatalf("enter truck: %v", err)
	}
	// Generic typed H-Armor matrix through the room interface.
	if res, ok := r.ApplyVehicleDamageTyped(apc.ID, player, 160, "rpg_heat", "rpg_heat"); !ok || res.FinalDamage != 128 {
		t.Fatalf("HEAT H-Armor = %+v ok=%v, want 128", res, ok)
	}
	if res, ok := r.ApplyVehicleDamageTyped(apc.ID, player, 220, "rpg_tandem", "rpg_tandem"); !ok || res.FinalDamage != 264 {
		t.Fatalf("TANDEM H-Armor = %+v ok=%v, want 264", res, ok)
	}
	if res, ok := r.ApplyVehicleDamageTyped(apc.ID, player, 55, "rpg_frag", "rpg_frag"); !ok || res.FinalDamage != 8 {
		t.Fatalf("FRAG H-Armor = %+v ok=%v, want 8", res, ok)
	}
	// Destroy occupied truck and verify occupants exit + cleanup + respawn cooldown.
	before := r.Vehicles()
	var respawnBefore uint32
	for _, v := range before {
		if v.ID == truck.ID {
			respawnBefore = v.RespawnTick
		}
	}
	_ = respawnBefore
	res, ok := r.ApplyVehicleDamageTyped(truck.ID, player, 500, "rpg_tandem", "rpg_tandem")
	if !ok || !res.Destroyed || res.Health != 0 || len(res.OccupantIDs) != 1 || res.OccupantIDs[0] != player || res.RespawnTick == 0 {
		t.Fatalf("destroy result = %+v ok=%v", res, ok)
	}
	p := r.players[player]
	if p.RidingVehicle != 0 || p.VehicleSeat != 0 {
		t.Fatalf("occupant not cleared: vehicle=%d seat=%d", p.RidingVehicle, p.VehicleSeat)
	}
	frames := r.Step()
	events := decodeEvents(t, frames)
	sawDestroyed, sawExit := false, false
	for _, ev := range events {
		if ev.Kind == protocol.EventVehicleDestroyed && ev.TargetID == truck.ID {
			sawDestroyed = true
		}
		if ev.Kind == protocol.EventVehicleExited && ev.TargetID == truck.ID && ev.Text == "destroyed" {
			sawExit = true
		}
	}
	if !sawDestroyed || !sawExit {
		t.Fatalf("destroy events missing: destroyed=%v exit=%v events=%+v", sawDestroyed, sawExit, events)
	}
	if got := findVehicle(t, r, "red-truck"); got.Alive || got.Health != 0 {
		t.Fatalf("destroyed truck view = %+v", got)
	}
	res2, ok2 := r.ApplyVehicleDamageTyped(truck.ID, player, 50, "rpg_heat", "rpg_heat")
	if !ok2 || !res2.Destroyed {
		t.Fatalf("idempotent damage on destroyed truck = %+v ok=%v", res2, ok2)
	}
}

func TestEngineerRPGTreeLOSAndDestructionLink(t *testing.T) {
	// Wall between explosion and player attenuates blast via T21 LOS.
	blocker := testBox("blocker", mapbake.Vec3{-3, 0, -3.5}, mapbake.Vec3{3, 4, -3.1})
	world := vehicleTestWorld(t, 200, []mapbake.StaticBox{blocker}, nil)
	r := newTestRoom(t, world, 81, nil)
	shooter := joinEngineer(t, r, "rpg7")
	target := joinAssault(t, r)
	r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 10}, 0, 0)
	r.TeleportPlayer(target, mapbake.Vec3{0, 0, -5}, 0, 0)
	r.SetPlayerVitals(target, 250, 0)
	// Explosion at z=0 -> distance to torso ~5, radius 6 (HEAT): factor ~0.15..0.5;
	// blocker is at z=-3.1..-3.5 between origin z=0 and target z=-5 -> occluded.
	before := int(r.players[target].Health)
	_ = explodeAt(t, r, shooter, TeamBlue, "heat", mapbake.Vec3{0, 0.9, 0})
	dmgBlocked := before - int(r.players[target].Health)
	if dmgBlocked <= 0 {
		t.Fatalf("blocked explosion did no damage: %d", dmgBlocked)
	}
	// Control without blocker in LOS yields strictly more damage.
	world2 := vehicleTestWorld(t, 200, nil, nil)
	r2 := newTestRoom(t, world2, 81, nil)
	shooter2 := joinEngineer(t, r2, "rpg7")
	target2 := joinAssault(t, r2)
	r2.TeleportPlayer(shooter2, mapbake.Vec3{0, 0, 10}, 0, 0)
	r2.TeleportPlayer(target2, mapbake.Vec3{0, 0, -5}, 0, 0)
	r2.SetPlayerVitals(target2, 250, 0)
	_ = explodeAt(t, r2, shooter2, TeamBlue, "heat", mapbake.Vec3{0, 0.9, 0})
	dmgOpen := 250 - int(r2.players[target2].Health)
	if dmgOpen <= dmgBlocked {
		t.Fatalf("open damage %d should exceed blocked %d", dmgOpen, dmgBlocked)
	}
}

func TestEngineerDeterministicReplayDigest(t *testing.T) {
	run := func(selectVariant string, aimYaw float64) (string, []protocol.Event) {
		world := vehicleTestWorld(t, 300, nil, []mapbake.VehicleSpawn{
			{ID: "red-truck", Team: "red", Vehicle: "truck", Position: mapbake.Vec3{0, 0, -40}, YawDeg: 0},
		})
		r := newTestRoom(t, world, 91, nil)
		shooter := joinEngineer(t, r, "rpg7")
		r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 0}, aimYaw, 0)
		if selectVariant != "" {
			if err := r.RequestToolCommand(shooter, protocol.ToolCommand{Action: protocol.ToolActionSelectVariant, Variant: selectVariant}); err != nil {
				t.Fatalf("select variant: %v", err)
			}
		}
		var all []protocol.Event
		for i := 0; i < 40; i++ {
			all = append(all, decodeEvents(t, r.Step())...)
		}
		seq := uint32(0)
		for tick := 0; tick < 180; tick++ {
			seq++
			buttons := uint16(0)
			if tick == 0 {
				buttons = protocol.ButtonUseGadget
			}
			submit(t, r, shooter, protocol.ClientInput{Seq: seq, ClientTick: seq, Yaw: aimYaw, Pitch: 0, Buttons: buttons})
			all = append(all, decodeEvents(t, r.Step())...)
		}
		return r.Digest(), all
	}
	d1, e1 := run("heat", 0)
	d2, e2 := run("heat", 0)
	if d1 != d2 {
		t.Fatalf("deterministic replay diverged: %s vs %s", d1, d2)
	}
	if len(e1) != len(e2) {
		t.Fatalf("event count diverged: %d vs %d", len(e1), len(e2))
	}
	for i := range e1 {
		if e1[i] != e2[i] {
			t.Fatalf("event %d diverged: %+v vs %+v", i, e1[i], e2[i])
		}
	}
	d3, _ := run("frag", 0)
	if d3 == d1 {
		t.Fatal("different RPG variant should change room digest")
	}
	d4, _ := run("heat", 0.2)
	if d4 == d1 {
		t.Fatal("different aim should change room digest")
	}
}

func TestEngineerRepairDeterministicDigest(t *testing.T) {
	run := func() string {
		world := vehicleTestWorld(t, 300, nil, []mapbake.VehicleSpawn{
			{ID: "blue-truck", Team: "blue", Vehicle: "truck", Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0},
		})
		r := newTestRoom(t, world, 93, nil)
		eng := joinEngineer(t, r, "repair_tool")
		truck := findVehicle(t, r, "blue-truck")
		r.ApplyVehicleDamage(truck.ID, 0, 100, "test")
		r.TeleportPlayer(eng, mapbake.Vec3{10, 0, 2.5}, 0, 0)
		if err := r.RequestToolCommand(eng, protocol.ToolCommand{Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: truck.ID}); err != nil {
			t.Fatalf("repair: %v", err)
		}
		for i := 0; i < 100; i++ {
			r.Step()
		}
		return r.Digest()
	}
	if a, b := run(), run(); a != b {
		t.Fatalf("repair replay diverged: %s vs %s", a, b)
	}
}

func TestEngineerRPGProjectileFallsWithGravity(t *testing.T) {
	world := vehicleTestWorld(t, 400, nil, nil)
	r := newTestRoom(t, world, 95, nil)
	shooter := joinEngineer(t, r, "rpg7")
	r.TeleportPlayer(shooter, mapbake.Vec3{0, 10, 0}, 0, 0.5) // aim upward
	submit(t, r, shooter, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 0.5, Buttons: protocol.ButtonUseGadget})
	r.Step()
	audit := r.RPGProjectileAudit()
	if len(audit) != 1 {
		t.Fatalf("expected 1 rpg projectile, got %d", len(audit))
	}
	if audit[0].Gravity <= 0 || audit[0].Vel[1] <= 0 {
		t.Fatalf("projectile should have upward velocity and gravity: %+v", audit[0])
	}
	// Step a few ticks with no input: gravity reduces vy and rocket stays in flight.
	for i := 0; i < 5; i++ {
		r.Step()
	}
	audit2 := r.RPGProjectileAudit()
	if len(audit2) != 1 {
		t.Fatalf("projectile disappeared early: %d", len(audit2))
	}
	if audit2[0].Vel[1] >= audit[0].Vel[1] {
		t.Fatalf("gravity did not reduce vy: %v -> %v", audit[0].Vel[1], audit2[0].Vel[1])
	}
}

func TestEngineerRepairRejectEventAuditFlush(t *testing.T) {
	world := vehicleTestWorld(t, 300, nil, []mapbake.VehicleSpawn{
		{ID: "blue-truck", Team: "blue", Vehicle: "truck", Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0},
	})
	r := newTestRoom(t, world, 97, nil)
	eng := joinEngineer(t, r, "repair_tool")
	r.TeleportPlayer(eng, mapbake.Vec3{100, 0, 100}, 0, 0)
	if err := r.RequestToolCommand(eng, protocol.ToolCommand{Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: 1}); err == nil {
		t.Fatal("expected too_far rejection")
	}
	frames := r.Step()
	events := decodeEvents(t, frames)
	ev := assertEventKind(t, events, protocol.EventToolDenied)
	if ev.Text != ToolRejectTooFar || ev.ActorID != eng {
		t.Fatalf("tool denied event = %+v", ev)
	}
	toolStateSeen := false
	for _, f := range frames {
		if protocol.MessageTypeOf(f.Data) == protocol.MessageToolState && f.PlayerID == eng {
			st, err := protocol.DecodeToolState(f.Data)
			if err != nil {
				t.Fatalf("decode tool state: %v", err)
			}
			if !st.Accepted && st.Reason == ToolRejectTooFar {
				toolStateSeen = true
			}
		}
	}
	if !toolStateSeen {
		t.Fatal("rejected ToolState frame not delivered")
	}
}
