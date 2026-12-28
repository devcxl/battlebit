package room

import (
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/rules"
)

func TestBotAutoFillYieldsToHumansAndDisables(t *testing.T) {
	world := syntheticWorld(t, 200, 2, nil, nil, flatSpawns())
	r := newTestRoom(t, world, 1, func(c *Config) {
		c.BotFillPerTeam = 3
	})
	if got := r.BotCount(); got != 6 {
		t.Fatalf("initial bot count = %d, want 6", got)
	}
	if blue, red := r.BotCounts(); blue != 3 || red != 3 {
		t.Fatalf("initial bot counts = %d/%d, want 3/3", blue, red)
	}
	for _, id := range r.BotIDs() {
		if !r.IsBot(id) {
			t.Fatalf("bot %d not marked as bot", id)
		}
	}
	if r.PlayerCount() != 0 {
		t.Fatalf("PlayerCount with only bots = %d, want 0", r.PlayerCount())
	}

	// First human joins blue and yields one blue bot (team balance).
	h1, err := r.Join()
	if err != nil {
		t.Fatalf("Join h1: %v", err)
	}
	if blue, red := r.BotCounts(); blue != 2 || red != 3 {
		t.Fatalf("after human1 bot counts = %d/%d, want 2/3", blue, red)
	}
	if r.PlayerCount() != 1 || r.IsBot(h1) {
		t.Fatalf("PlayerCount=%d IsBot(h1)=%v, want 1/false", r.PlayerCount(), r.IsBot(h1))
	}
	// Second human joins the other team and yields a red bot.
	h2, err := r.Join()
	if err != nil {
		t.Fatalf("Join h2: %v", err)
	}
	if blue, red := r.BotCounts(); blue != 2 || red != 2 {
		t.Fatalf("after human2 bot counts = %d/%d, want 2/2", blue, red)
	}
	if r.BotCount() != 4 {
		t.Fatalf("bot count = %d, want 4", r.BotCount())
	}

	// Runtime disable removes all auto-fill bots; enabling refills accounting
	// for the two existing humans.
	r.SetBotFill(0)
	if r.BotCount() != 0 {
		t.Fatalf("bot count after SetBotFill(0) = %d, want 0", r.BotCount())
	}
	r.SetBotFill(2)
	if blue, red := r.BotCounts(); blue != 1 || red != 1 {
		t.Fatalf("refilled bot counts = %d/%d, want 1/1", blue, red)
	}

	// Humans leaving restores bots up to the target.
	r.Leave(h1)
	r.Leave(h2)
	if blue, red := r.BotCounts(); blue != 2 || red != 2 {
		t.Fatalf("bot counts after humans left = %d/%d, want 2/2", blue, red)
	}
}

func TestBotCapturesPointRespawnsAndBleedsTickets(t *testing.T) {
	r := newRulesRoom(t, []mapbake.ControlPoint{
		{ID: "A", Name: "A", Position: mapbake.Vec3{15, 0, 0}, Radius: 8},
	}, nil)
	bot, err := r.AddBot(TeamBlue)
	if err != nil {
		t.Fatalf("AddBot: %v", err)
	}
	// Human observer on the other team, far from the point and out of range.
	human, err := r.JoinWithUser(501)
	if err != nil {
		t.Fatalf("JoinWithUser: %v", err)
	}
	teleport(t, r, human, 80, 80)

	var events []protocol.Event
	for i := 0; i < 120; i++ {
		events = append(events, decodeEvents(t, r.Step())...)
	}
	pt := r.MatchPoints()[0]
	if pt.Owner != rules.TeamBlue {
		t.Fatalf("point owner = %v, want blue (progress=%v)", pt.Owner, pt.Progress)
	}
	res := r.MatchResult()
	if !(res.RedTickets < 100) {
		t.Fatalf("red tickets after blue capture = %v, want < 100 (bleed)", res.RedTickets)
	}
	// Bot participates in match rules but never appears as an account participant.
	if parts := r.MatchParticipants(); len(parts) != 1 || parts[0].UserID != 501 {
		t.Fatalf("participants = %+v, want only human 501", parts)
	}

	// Down the bot: it gives up, dies, waits out respawn delay and respawns at
	// the captured point through the authoritative respawn path.
	if !r.SetPlayerVitals(bot, 0, 0) {
		t.Fatal("SetPlayerVitals failed")
	}
	events = events[:0]
	for i := 0; i < 220; i++ {
		events = append(events, decodeEvents(t, r.Step())...)
	}
	ms, ok := r.MedicalStateForPlayer(bot)
	if !ok || ms.Dead || ms.Downed {
		t.Fatalf("bot did not respawn: %+v ok=%v", ms, ok)
	}
	kinds := eventKinds(events)
	if kinds[protocol.EventPlayerDied] == 0 || kinds[protocol.EventPlayerSpawned] == 0 {
		t.Fatalf("missing death/spawn events: %+v", kinds)
	}
	respawnAtPoint := false
	for _, ev := range events {
		if ev.Kind == protocol.EventPlayerSpawned && ev.ActorID == bot {
			if ev.Text != "cp:A" {
				t.Fatalf("bot respawn spawn = %q, want cp:A", ev.Text)
			}
			respawnAtPoint = true
		}
	}
	if !respawnAtPoint {
		t.Fatalf("missing bot respawn event at captured point: %+v", events)
	}
}

func TestSoloHumanWithBotsCanCaptureAndAdvanceTickets(t *testing.T) {
	r := newRulesRoom(t, []mapbake.ControlPoint{
		{ID: "A", Name: "A", Position: mapbake.Vec3{0, 0, 0}, Radius: 10},
	}, func(c *Config) {
		c.BotFillPerTeam = 1
	})
	if blue, red := r.BotCounts(); blue != 1 || red != 1 {
		t.Fatalf("pre-join bots = %d/%d, want 1/1", blue, red)
	}
	human, err := r.JoinWithUser(501)
	if err != nil {
		t.Fatalf("JoinWithUser: %v", err)
	}
	blueBots, redBots := r.BotCounts()
	if blueBots != 0 || redBots != 1 {
		t.Fatalf("after human join bots = %d/%d, want 0/1", blueBots, redBots)
	}
	teleport(t, r, human, 0, 0)
	for _, id := range r.BotIDs() {
		teleport(t, r, id, 90, 90)
	}
	for i := 0; i < 30; i++ {
		r.Step()
	}
	pt := r.MatchPoints()[0]
	if pt.Owner != rules.TeamBlue {
		t.Fatalf("point owner = %v, want blue after solo capture", pt.Owner)
	}
	stats, ok := r.ParticipantStats(501)
	if !ok || stats.Captures != 1 || stats.Score < scorePerCapture {
		t.Fatalf("human capture stats = %+v ok=%v", stats, ok)
	}
	if res := r.MatchResult(); !(res.RedTickets < 100) {
		t.Fatalf("red tickets = %v, want < 100 from capture bleed", res.RedTickets)
	}
}

func TestBotCombatFiresDamagesDownsAndReloads(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	r := newCombatRoom(t, reg, nil, nil)
	bot, err := r.AddBot(TeamBlue)
	if err != nil {
		t.Fatalf("AddBot: %v", err)
	}
	target, err := r.Join()
	if err != nil {
		t.Fatalf("Join: %v", err)
	}
	teleport(t, r, bot, 0, 0)
	teleport(t, r, target, 0, -8)
	if !r.SetPlayerVitals(target, 10, 0) {
		t.Fatal("SetPlayerVitals failed")
	}
	var events []protocol.Event
	downed := false
	for i := 0; i < 600; i++ {
		events = append(events, decodeEvents(t, r.Step())...)
		if eventKinds(events)[protocol.EventPlayerDowned] > 0 {
			downed = true
			break
		}
	}
	if !downed {
		t.Fatalf("bot failed to down target; shots=%d events=%d", r.Stats().Shots, len(events))
	}
	foundDamage := false
	for _, ev := range events {
		if ev.Kind == protocol.EventCombatDamage && ev.ActorID == bot && ev.TargetID == target {
			foundDamage = true
		}
	}
	if !foundDamage {
		t.Fatalf("missing bot combat damage event: %+v", events)
	}
	ms, _ := r.MedicalStateForPlayer(target)
	if !ms.Downed || ms.Dead {
		t.Fatalf("target state = %+v, want downed", ms)
	}

	// Reload: a bot with an empty magazine reloads through the normal weapon
	// state machine and emits ReloadStarted/ReloadFinished events.
	r2 := newCombatRoom(t, reg, nil, nil)
	bot2, err := r2.AddBot(TeamBlue)
	if err != nil {
		t.Fatalf("AddBot r2: %v", err)
	}
	human, err := r2.Join()
	if err != nil {
		t.Fatalf("Join r2: %v", err)
	}
	teleport(t, r2, bot2, 0, 0)
	teleport(t, r2, human, 80, 80)
	r2.players[bot2].Weapon.SetAmmo(0, 120)
	var reloadEvents []protocol.Event
	for i := 0; i < 220; i++ {
		reloadEvents = append(reloadEvents, decodeEvents(t, r2.Step())...)
	}
	kinds := eventKinds(reloadEvents)
	if kinds[protocol.EventReloadStarted] == 0 || kinds[protocol.EventReloadFinished] == 0 {
		t.Fatalf("bot reload events missing: %+v", kinds)
	}
	st, _ := r2.CombatPlayerState(bot2)
	if st.Ammo <= 0 || st.Reserve >= 120 {
		t.Fatalf("bot ammo after reload = %+v, want reloaded magazine", st)
	}
}

func TestHumanKillCreditAndSettlementWithBots(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	r := newCombatRoom(t, reg, nil, func(c *Config) {
		c.TickRate = 60
		c.Rules.InitialTickets = 50
		c.Rules.MatchDurationSeconds = 1.5
		c.Rules.RespawnDelaySeconds = 0.1
	})
	human, err := r.JoinWithUser(501)
	if err != nil {
		t.Fatalf("JoinWithUser: %v", err)
	}
	bot, err := r.AddBot(TeamRed)
	if err != nil {
		t.Fatalf("AddBot: %v", err)
	}
	teleport(t, r, human, 0, 0)
	teleport(t, r, bot, 0, -10)
	if !r.SetPlayerVitals(bot, 10, 0) {
		t.Fatal("SetPlayerVitals failed")
	}
	if err := r.SubmitInput(human, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonFire}); err != nil {
		t.Fatalf("SubmitInput: %v", err)
	}
	var events []protocol.Event
	downed := false
	for i := 0; i < 60 && !downed; i++ {
		events = append(events, decodeEvents(t, r.Step())...)
		downed = eventKinds(events)[protocol.EventPlayerDowned] > 0
	}
	if !downed {
		t.Fatalf("human did not down bot; events=%+v", events)
	}
	if err := r.RequestMedicalAction(bot, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("bot GiveUp: %v", err)
	}
	for i := 0; i < 200; i++ {
		events = append(events, decodeEvents(t, r.Step())...)
		if r.MatchResult().Status == rules.StatusFinished {
			break
		}
	}
	ps, ok := r.ParticipantStats(501)
	if !ok || ps.Kills != 1 || ps.Score < scorePerKill {
		t.Fatalf("human participant stats = %+v ok=%v, want 1 kill", ps, ok)
	}
	res := r.MatchResult()
	if res.Status != rules.StatusFinished || res.Reason != "time_limit" {
		t.Fatalf("match result = %+v, want time_limit finish", res)
	}
	if res.RedTickets >= 50 {
		t.Fatalf("red tickets = %v, want death ticket cost deducted", res.RedTickets)
	}
	if parts := r.MatchParticipants(); len(parts) != 1 || parts[0].UserID != 501 {
		t.Fatalf("participants = %+v, want only human 501", parts)
	}
	if eventKinds(events)[protocol.EventMatchEnded] == 0 {
		t.Fatalf("MatchEnded event missing for human listener")
	}
}

func TestBotTickBudgetAndFramesOnlyForHumans(t *testing.T) {
	world := syntheticWorld(t, 200, 2, nil, nil, flatSpawns())
	r := newTestRoom(t, world, 1, func(c *Config) {
		c.BotFillPerTeam = 6
	})
	if r.BotCount() != 12 {
		t.Fatalf("bot count = %d, want 12", r.BotCount())
	}
	// Bot-only rooms generate no network frames at all.
	if frames := r.Step(); len(frames) != 0 {
		t.Fatalf("bot-only room produced %d outbound frames, want 0", len(frames))
	}
	start := time.Now()
	const ticks = 600
	for i := 0; i < ticks; i++ {
		r.Step()
	}
	avg := time.Since(start) / ticks
	if avg > 5*time.Millisecond {
		t.Fatalf("avg tick with 12 bots = %v, want < 5ms", avg)
	}
	// With a human listener every outbound frame targets only that human.
	human, err := r.JoinWithUser(900)
	if err != nil {
		t.Fatalf("JoinWithUser: %v", err)
	}
	for i := 0; i < 60; i++ {
		for _, f := range r.Step() {
			if f.PlayerID != human {
				t.Fatalf("outbound frame addressed to bot/non-listener %d", f.PlayerID)
			}
		}
	}
	if r.BotCount() != 11 {
		t.Fatalf("bot count after human join = %d, want 11", r.BotCount())
	}
}

// BenchmarkRoomBotFill12 measures one deterministic tick with 6 bots per team
// (12 bots, no human listeners) on the official 2km saltline map.
func BenchmarkRoomBotFill12(b *testing.B) {
	path := FindMapPath("saltline-2km")
	if path == "" {
		b.Skip("saltline-2km collision package not found")
	}
	r, err := New(Config{Name: "bench", Seed: 1, MapPath: path, BotFillPerTeam: 6})
	if err != nil {
		b.Fatalf("New: %v", err)
	}
	for i := 0; i < 60; i++ {
		r.Step()
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		r.Step()
	}
}
