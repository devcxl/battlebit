package game_test

import (
	"math"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	simroom "github.com/devcxl/battlebit/server/internal/room"
	"github.com/devcxl/battlebit/server/internal/rules"
)

func TestGoldenPresetIsCompactAndLeavesLegacyModesUnchanged(t *testing.T) {
	cfg, err := game.RoomPoolConfigForPreset(game.RoomPresetGolden)
	if err != nil {
		t.Fatalf("golden preset: %v", err)
	}
	tmpl := cfg.Template
	if tmpl.Map != "golden-frontline" || tmpl.Mode != "golden" || tmpl.MaxPlayers != 16 {
		t.Fatalf("golden template = map %q mode %q max %d, want golden-frontline/golden/16", tmpl.Map, tmpl.Mode, tmpl.MaxPlayers)
	}
	if tmpl.BotsPerTeam != 8 {
		t.Fatalf("golden bots per team = %d, want 8", tmpl.BotsPerTeam)
	}
	if tmpl.Rules.InitialTickets != 120 || tmpl.Rules.MatchDurationSeconds != 300 || tmpl.Rules.RespawnDelaySeconds != 3 {
		t.Fatalf("golden rules = %+v, want 120 tickets / 300s / 3s respawn", tmpl.Rules)
	}
	merged, err := rules.DefaultConfig().Overlay(tmpl.Rules).Normalize()
	if err != nil {
		t.Fatalf("normalize golden rules: %v", err)
	}
	if merged.InitialTickets != 120 || merged.MatchDurationSeconds != 300 || merged.RespawnDelaySeconds != 3 ||
		merged.TicketBleedPerPointPerSecond != 0.5 || merged.CaptureRatePerSecond != 0.125 {
		t.Fatalf("golden normalized rules = %+v", merged)
	}
	if tmpl.BotTuning.SenseRange != 80 || tmpl.BotTuning.ReactionMinSeconds != 0.35 || tmpl.BotTuning.AimErrorYaw != 0.065 || tmpl.BotTuning.SpawnProtectionSeconds != 2.0 || tmpl.BotTuning.SpawnSafeRadius != 12 {
		t.Fatalf("golden bot tuning = %+v", tmpl.BotTuning)
	}

	// Legacy presets keep their original parameters and no rule/bot overlays.
	debug := game.DefaultRoomPoolConfig()
	if debug.Template.Map != "training-400m" || debug.Template.Mode != "conquest" ||
		debug.Template.MaxPlayers != 32 || debug.Template.BotsPerTeam != 0 ||
		debug.Template.Rules != (rules.Config{}) || debug.Template.BotTuning != (simroom.BotTuning{}) {
		t.Fatalf("debug preset changed: %+v", debug.Template)
	}
	conquest, err := game.RoomPoolConfigForPreset(game.RoomPresetConquest256)
	if err != nil {
		t.Fatalf("conquest preset: %v", err)
	}
	if conquest.Template.Map != "saltline-2km" || conquest.Template.Mode != "conquest-256" ||
		conquest.Template.MaxPlayers != 256 || conquest.Template.BotsPerTeam != 6 ||
		conquest.Template.Rules != (rules.Config{}) || conquest.Template.BotTuning != (simroom.BotTuning{}) {
		t.Fatalf("conquest-256 preset changed: %+v", conquest.Template)
	}
	staticRules, err := rules.LoadConfigFile(rules.FindConfigPath())
	if err != nil {
		t.Fatalf("load shared/data/rules.json: %v", err)
	}
	if staticRules.InitialTickets != 500 || staticRules.MatchDurationSeconds != 1800 || staticRules.RespawnDelaySeconds != 5 {
		t.Fatalf("shared rules.json changed: %+v", staticRules)
	}
}

func TestGoldenPresetRoomListingHandshakeAndRules(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool = game.DefaultGoldenRoomPoolConfig()
	})
	sim := env.srv.RoomSimulation()
	if sim == nil {
		t.Fatal("missing golden room simulation")
	}
	if sim.BotCount() != 16 {
		t.Fatalf("initial golden bots = %d, want 16 (8 per team)", sim.BotCount())
	}
	if blue, red := sim.BotCounts(); blue != 8 || red != 8 {
		t.Fatalf("initial golden bot counts = %d/%d, want 8/8", blue, red)
	}
	world := sim.World()
	if world.MapID() != "golden-frontline" || world.Size() != 1024 || world.PlayableSize() != 400 {
		t.Fatalf("golden world = map %s size %v playable %v", world.MapID(), world.Size(), world.PlayableSize())
	}
	if len(world.ControlPoints()) != 3 || len(world.SpawnZones()) != 2 {
		t.Fatalf("golden metadata points=%d spawns=%d, want 3/2", len(world.ControlPoints()), len(world.SpawnZones()))
	}
	time.Sleep(50 * time.Millisecond)
	if tick := sim.Stats().Tick; tick != 0 {
		t.Fatalf("empty golden room ticked to %d before human join", tick)
	}
	rs := fetchRooms(t, env)
	if len(rs.Rooms) != 1 || rs.Rooms[0].Map != "golden-frontline" || rs.Rooms[0].Mode != "golden" ||
		rs.Rooms[0].MaxPlayers != 16 || rs.Rooms[0].Bots != 16 || rs.Rooms[0].Status != "empty" {
		t.Fatalf("golden room listing = %+v", rs.Rooms)
	}

	c, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial golden room: %v", err)
	}
	defer c.Close()
	expectPlayerJoined(t, c)
	if c.Ack().RoomID != "room-1" || c.Ack().Queued || c.Ack().MapID != "golden-frontline" {
		t.Fatalf("golden ack = %+v, want room-1/golden-frontline", c.Ack())
	}
	waitFor(t, 3*time.Second, func() bool {
		return sim.PlayerCount() == 1 && sim.BotCount() == 15
	}, "human joined golden room and one blue bot yielded")
	if blue, red := sim.BotCounts(); blue != 7 || red != 8 {
		t.Fatalf("post-join golden bots = %d/%d, want 7/8", blue, red)
	}
	waitFor(t, 3*time.Second, func() bool {
		rs := fetchRooms(t, env)
		return len(rs.Rooms) == 1 && rs.Rooms[0].Players == 1 && rs.Rooms[0].Bots == 15 && rs.Rooms[0].Status == "open"
	}, "golden room listing reflects human + 15 bots")

	ms, ok := sim.MatchStateForPlayer(simStablePlayerID(t, sim))
	if !ok {
		// fall back through any joined player id
		for _, id := range simPlayerIDs(sim) {
			if st, ok2 := sim.MatchStateForPlayer(id); ok2 && !sim.IsBot(id) {
				ms, ok = st, true
				break
			}
		}
	}
	if !ok {
		t.Fatal("missing golden MatchState")
	}
	if ms.DurationMs != 300000 || ms.TimeRemainingMs > 300000 || ms.TimeRemainingMs < 290000 {
		t.Fatalf("golden match timing = duration %d remaining %d, want 300000/~295000", ms.DurationMs, ms.TimeRemainingMs)
	}
	if ms.BlueTickets != 120 || ms.RedTickets != 120 {
		t.Fatalf("golden initial tickets = %.1f/%.1f, want 120/120", ms.BlueTickets, ms.RedTickets)
	}
	if len(ms.Points) != 3 {
		t.Fatalf("golden MatchState points = %d, want 3", len(ms.Points))
	}
	waitFor(t, time.Second, func() bool { return sim.Stats().Tick > 0 }, "golden room tick loop starts on human join")
	// Joining human spawns facing the map center and keeps that orientation on
	// the first ticks before any client input is processed.
	humanID := simStablePlayerID(t, sim)
	auth, ok := sim.AuthorityState(humanID)
	if !ok {
		t.Fatal("missing authority state for joined human")
	}
	wantYaw := math.Atan2(auth.Pos.X, auth.Pos.Z)
	if math.Abs(auth.Yaw-wantYaw) > 1e-6 || math.Abs(wantYaw) < 1e-3 {
		t.Fatalf("golden spawn yaw = %.4f, want %.4f facing map center", auth.Yaw, wantYaw)
	}
}

func simStablePlayerID(t *testing.T, sim *simroom.Room) uint32 {
	t.Helper()
	for _, id := range simPlayerIDs(sim) {
		if !sim.IsBot(id) {
			return id
		}
	}
	return 0
}

func simPlayerIDs(sim *simroom.Room) []uint32 {
	// MatchStateForPlayer is cheap; probes the stable low ids used by Join.
	var out []uint32
	for id := uint32(1); id <= 32; id++ {
		if _, ok := sim.MatchStateForPlayer(id); ok {
			out = append(out, id)
		}
	}
	return out
}

// TestGoldenPresetBotsEngageImmediatelyAndMatchSettles deterministically steps
// the golden-frontline room with the preset rules/bots/tuning: bots must fire
// and damage each other within 15s, capture the central point quickly, and the
// short match must settle well inside the 5-minute limit.
func TestGoldenPresetBotsEngageImmediatelyAndMatchSettles(t *testing.T) {
	tmpl := game.DefaultGoldenRoomPoolConfig().Template
	mapPath := simroom.FindMapPath(tmpl.Map)
	if mapPath == "" {
		t.Skip("golden-frontline collision package not found")
	}
	sim, err := simroom.New(simroom.Config{
		Name:           "golden-deterministic",
		Seed:           7,
		MapPath:        mapPath,
		TickRate:       60,
		Rules:          tmpl.Rules,
		BotFillPerTeam: tmpl.BotsPerTeam,
		BotTuning:      tmpl.BotTuning,
	})
	if err != nil {
		t.Fatalf("new golden sim: %v", err)
	}
	human, err := sim.JoinWithUser(501)
	if err != nil {
		t.Fatalf("join golden sim: %v", err)
	}
	const (
		maxTicks      = 60 * 300
		fifteenSecond = 60 * 15
		twoMinutes    = 60 * 120
	)
	firstShot, firstDamage, firstDeath, firstCapture := -1, -1, -1, -1
	var firstCapturePoint string
	final := rules.Result{}
	for tick := 0; tick < maxTicks; tick++ {
		for _, f := range sim.Step() {
			if f.PlayerID != human {
				continue
			}
			ev, ok := decodeGoldenEvent(f.Data)
			if !ok {
				continue
			}
			switch ev.Kind {
			case protocol.EventShotFired:
				if firstShot < 0 {
					firstShot = tick
				}
			case protocol.EventCombatDamage:
				if firstDamage < 0 {
					firstDamage = tick
				}
			case protocol.EventPlayerDied:
				if firstDeath < 0 {
					firstDeath = tick
				}
			case protocol.EventCaptureProgress:
				if ev.Param2 == 1 && ev.Value == 100 && firstCapture < 0 {
					firstCapture = tick
					firstCapturePoint = ev.Text
				}
			}
		}
		final = sim.MatchResult()
		if final.Status == rules.StatusFinished {
			break
		}
	}
	if firstShot < 0 || firstShot > fifteenSecond {
		t.Fatalf("first bot ShotFired at tick %d (%.2fs), want within 15s", firstShot, float64(firstShot)/60)
	}
	if firstDamage < 0 || firstDamage > fifteenSecond {
		t.Fatalf("first CombatDamage at tick %d (%.2fs), want within 15s", firstDamage, float64(firstDamage)/60)
	}
	if firstDeath < 0 || firstDeath > thirtySecondTicks() {
		t.Fatalf("first death at tick %d (%.2fs), want within 30s", firstDeath, float64(firstDeath)/60)
	}
	if firstCapture < 0 || firstCapture > sixtySecondTicks() {
		t.Fatalf("first capture at tick %d (%.2fs), want within 60s", firstCapture, float64(firstCapture)/60)
	}
	if final.Status != rules.StatusFinished {
		t.Fatalf("golden match did not settle within 300s (tickets blue=%.1f red=%.1f)", final.BlueTickets, final.RedTickets)
	}
	if final.ElapsedSeconds <= 0 || final.ElapsedSeconds > 300 {
		t.Fatalf("golden match elapsed = %.1fs, want <= 300s", final.ElapsedSeconds)
	}
	if final.ElapsedSeconds > 240 {
		t.Fatalf("golden match elapsed = %.1fs, want a short match (<= 240s, target ~2-4 min)", final.ElapsedSeconds)
	}
	t.Logf("golden deterministic: shot=%.1fs damage=%.1fs death=%.1fs capture=%.1fs(%s) settle=%.1fs reason=%s winner=%d",
		float64(firstShot)/60, float64(firstDamage)/60, float64(firstDeath)/60, float64(firstCapture)/60,
		firstCapturePoint, final.ElapsedSeconds, final.Reason, final.Winner)
	// Human observer still exists and bots respawned repeatedly during the match.
	if sim.PlayerCount() != 1 || sim.BotCount() != 15 {
		t.Fatalf("golden room entities at end: humans=%d bots=%d, want 1/15", sim.PlayerCount(), sim.BotCount())
	}
	if firstCapture <= twoMinutes && firstDeath <= twoMinutes {
		// keep constants referenced for clarity of the 2-minute golden path budget
	}
}

func thirtySecondTicks() int { return 60 * 30 }

func sixtySecondTicks() int { return 60 * 60 }

// TestGoldenHumanCapturesCentralPointAndTicketsBleed verifies the golden rules
// let a sole human capture A (neutral, radius 26) in ~8s and start ticket bleed.
func TestGoldenHumanCapturesCentralPointAndTicketsBleed(t *testing.T) {
	tmpl := game.DefaultGoldenRoomPoolConfig().Template
	mapPath := simroom.FindMapPath(tmpl.Map)
	if mapPath == "" {
		t.Skip("golden-frontline collision package not found")
	}
	sim, err := simroom.New(simroom.Config{
		Name:     "golden-capture",
		Seed:     11,
		MapPath:  mapPath,
		TickRate: 60,
		Rules:    tmpl.Rules,
	})
	if err != nil {
		t.Fatalf("new golden sim: %v", err)
	}
	human, err := sim.JoinWithUser(777)
	if err != nil {
		t.Fatalf("join: %v", err)
	}
	world := sim.World()
	if !sim.TeleportPlayer(human, mapbake.Vec3{0, world.HeightAt(0, 0), 0}, 0, 0) {
		t.Fatal("teleport to A failed")
	}
	capturedTick := -1
	for tick := 0; tick < 60*12; tick++ {
		sim.Step()
		for _, pt := range sim.MatchPoints() {
			if pt.ID == "A" && pt.Owner == rules.TeamBlue && capturedTick < 0 {
				capturedTick = tick
			}
		}
	}
	if capturedTick < 0 {
		t.Fatal("human did not capture A within 12s")
	}
	if capturedTick > 60*10 {
		t.Fatalf("A capture took %.2fs, want <= 10s (golden captureRate 0.125 => ~8s)", float64(capturedTick)/60)
	}
	start := sim.MatchResult()
	for i := 0; i < 60*2; i++ {
		sim.Step()
	}
	after := sim.MatchResult()
	if !(after.RedTickets < start.RedTickets-0.5) {
		t.Fatalf("red tickets after 2s of blue advantage = %.2f (from %.2f), want bleed", after.RedTickets, start.RedTickets)
	}
	st, ok := sim.ParticipantStats(777)
	if !ok || st.Captures < 1 {
		t.Fatalf("human stats = %+v ok=%v, want >= 1 capture", st, ok)
	}
	if math.Abs(after.DurationSeconds-300) > 1e-9 {
		t.Fatalf("golden duration = %.2fs, want 300s", after.DurationSeconds)
	}
}

func decodeGoldenEvent(data []byte) (protocol.Event, bool) {
	if len(data) < 1 || protocol.MessageTypeOf(data) != protocol.MessageEvent {
		return protocol.Event{}, false
	}
	ev, err := protocol.DecodeEvent(data)
	if err != nil {
		return protocol.Event{}, false
	}
	return ev, true
}
