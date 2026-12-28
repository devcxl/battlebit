package rules

import (
	"math"
	"testing"
)

func approx(a, b float64) bool { return math.Abs(a-b) < 1e-6 }

func testConfig() Config {
	cfg := DefaultConfig()
	cfg.MatchDurationSeconds = 100
	cfg.CaptureRatePerSecond = 1
	cfg.ExtraPlayerCaptureBonus = 0.5
	cfg.MaxCaptureSpeedMultiplier = 2
	cfg.TicketBleedPerPointPerSecond = 0.5
	return cfg
}

func mustState(t *testing.T, cfg Config, points []PointDef, tickRate int) *State {
	t.Helper()
	st, err := New(cfg, points, tickRate)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return st
}

func TestDefaultConfigAndFile(t *testing.T) {
	cfg := DefaultConfig()
	if cfg.InitialTickets != 500 || cfg.MatchDurationSeconds != 1800 ||
		cfg.TicketBleedPerPointPerSecond != 0.5 || cfg.DeathTicketCost != 1 ||
		cfg.RespawnDelaySeconds != 5 || cfg.TieRule != TieRuleDraw {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
	if got := cfg.RespawnDelayTicks(60); got != 300 {
		t.Fatalf("RespawnDelayTicks(60) = %d, want 300", got)
	}
	path := FindConfigPath()
	if path == "" {
		t.Fatal("shared/data/rules.json not found")
	}
	loaded, err := LoadConfigFile(path)
	if err != nil {
		t.Fatalf("LoadConfigFile: %v", err)
	}
	if loaded != cfg {
		t.Fatalf("rules.json = %+v, want defaults %+v", loaded, cfg)
	}
	// Partial override keeps defaults for unspecified fields.
	merged, err := (Config{MatchDurationSeconds: 2}).Normalize()
	if err != nil {
		t.Fatalf("normalize override: %v", err)
	}
	if merged.MatchDurationSeconds != 2 || merged.InitialTickets != 500 {
		t.Fatalf("normalized override = %+v", merged)
	}
	if _, err := (Config{TieRule: "bogus"}).Normalize(); err == nil {
		t.Fatal("expected invalid tie rule error")
	}
}

// Blue captures partially, leaves; red enters and must roll back blue progress
// to 0 before reversing into red progress.
func TestCaptureRollbackThenReverse(t *testing.T) {
	cfg := testConfig()
	pt := []PointDef{{ID: "A", Name: "A", X: 0, Z: 0, Radius: 10}}
	st := mustState(t, cfg, pt, 10) // dt = 0.1, rate 1 -> 0.1/tick
	blue := Presence{ID: 1, Team: TeamBlue, X: 0, Z: 0}
	red := Presence{ID: 2, Team: TeamRed, X: 0, Z: 0}

	st.Step([]Presence{blue}, Deaths{})
	st.Step([]Presence{blue}, Deaths{})
	pts := st.Points()
	if !approx(pts[0].Progress, 0.2) || pts[0].ProgressTeam != TeamBlue || pts[0].Owner != TeamNeutral {
		t.Fatalf("after 2 blue ticks: %+v", pts[0])
	}

	// Red tick 1: rollback blue progress 0.2 -> 0.1, still blue progress.
	evs := st.Step([]Presence{red}, Deaths{})
	if len(evs) != 0 {
		t.Fatalf("unexpected events: %+v", evs)
	}
	pts = st.Points()
	if !approx(pts[0].Progress, 0.1) || pts[0].ProgressTeam != TeamBlue {
		t.Fatalf("rollback tick 1: %+v", pts[0])
	}
	// Red tick 2: rollback hits 0, progress team clears, no reverse yet.
	st.Step([]Presence{red}, Deaths{})
	pts = st.Points()
	if !approx(pts[0].Progress, 0) || pts[0].ProgressTeam != TeamNeutral || pts[0].Owner != TeamNeutral {
		t.Fatalf("rollback tick 2: %+v", pts[0])
	}
	// Red tick 3: reverse capture begins from 0 as red.
	st.Step([]Presence{red}, Deaths{})
	pts = st.Points()
	if !approx(pts[0].Progress, 0.1) || pts[0].ProgressTeam != TeamRed {
		t.Fatalf("reverse tick 1: %+v", pts[0])
	}
	// Finish red capture (need 10 more ticks at 0.1/tick; 10th completes).
	var captured []StepEvent
	for i := 0; i < 9; i++ {
		captured = append(captured, st.Step([]Presence{red}, Deaths{})...)
	}
	if len(captured) != 1 || captured[0].Kind != EventPointCaptured || captured[0].Owner != TeamRed {
		t.Fatalf("capture events = %+v, want red capture", captured)
	}
	pts = st.Points()
	if pts[0].Owner != TeamRed || pts[0].Progress != 0 || pts[0].ProgressTeam != TeamNeutral {
		t.Fatalf("after capture: %+v", pts[0])
	}
}

func TestCaptureMultiPlayerBonusCappedAndContestFreezes(t *testing.T) {
	cfg := testConfig()
	pt := []PointDef{{ID: "A", Name: "A", Radius: 10}, {ID: "B", Name: "B", X: 100, Radius: 10}}
	st := mustState(t, cfg, pt, 10)
	// 1 blue on A: 0.1/tick.
	st.Step([]Presence{{ID: 1, Team: TeamBlue}}, Deaths{})
	if p := st.Points()[0]; !approx(p.Progress, 0.1) {
		t.Fatalf("solo progress = %v, want 0.1", p.Progress)
	}
	// 3 blue on A: multiplier capped at 2 -> 0.2/tick -> 0.3.
	st.Step([]Presence{
		{ID: 1, Team: TeamBlue}, {ID: 2, Team: TeamBlue}, {ID: 3, Team: TeamBlue},
	}, Deaths{})
	if p := st.Points()[0]; !approx(p.Progress, 0.3) {
		t.Fatalf("3-player capped progress = %v, want 0.3", p.Progress)
	}
	// Contest freezes progress.
	st.Step([]Presence{
		{ID: 1, Team: TeamBlue}, {ID: 2, Team: TeamRed},
	}, Deaths{})
	if p := st.Points()[0]; !approx(p.Progress, 0.3) {
		t.Fatalf("contested progress changed: %v", p.Progress)
	}
	// Outside radius has no effect.
	st.Step([]Presence{{ID: 5, Team: TeamBlue, X: 50, Z: 50}}, Deaths{})
	if p := st.Points()[0]; !approx(p.Progress, 0.3) {
		t.Fatalf("outside-radius progress changed: %v", p.Progress)
	}
}

func TestSpawnLockEnemyEntersAndLeaves(t *testing.T) {
	cfg := testConfig()
	pt := []PointDef{{ID: "A", Name: "A", Radius: 10, InitialOwner: TeamBlue}}
	st := mustState(t, cfg, pt, 10)
	st.Step(nil, Deaths{})
	if st.Points()[0].SpawnLocked {
		t.Fatal("owned point should not start locked")
	}
	// Enemy enters: immediate lock for owner.
	st.Step([]Presence{{ID: 2, Team: TeamRed, X: 5}}, Deaths{})
	if !st.Points()[0].SpawnLocked {
		t.Fatal("enemy inside radius must trigger spawn lock")
	}
	// Enemy leaves: unlock.
	st.Step([]Presence{{ID: 2, Team: TeamRed, X: 20}}, Deaths{})
	if st.Points()[0].SpawnLocked {
		t.Fatal("enemy leaving radius must clear spawn lock")
	}
	// Same-team presence does not lock.
	st.Step([]Presence{{ID: 1, Team: TeamBlue, X: 5}}, Deaths{})
	if st.Points()[0].SpawnLocked {
		t.Fatal("own team must not lock spawn")
	}
	// Neutral points never lock.
	neutral := mustState(t, cfg, []PointDef{{ID: "N", Radius: 10}}, 10)
	neutral.Step([]Presence{{ID: 1, Team: TeamBlue}}, Deaths{})
	if neutral.Points()[0].SpawnLocked {
		t.Fatal("neutral point should not report spawn lock")
	}
}

func TestTicketsDeathBleedAndDepletion(t *testing.T) {
	cfg := testConfig()
	cfg.InitialTickets = 10
	cfg.TicketBleedPerPointPerSecond = 1
	// Blue starts with 2 points vs red 0 => red bleeds 2/s.
	pts := []PointDef{
		{ID: "A", Radius: 10, InitialOwner: TeamBlue},
		{ID: "B", Radius: 10, InitialOwner: TeamBlue},
	}
	st := mustState(t, cfg, pts, 10) // dt 0.1 -> red bleeds 0.2/tick
	st.Step(nil, Deaths{Blue: 1})    // blue 10-1=9, red 10-0.2=9.8
	blue, red := st.Tickets()
	if !approx(blue, 9) || !approx(red, 9.8) {
		t.Fatalf("tickets = (%.2f, %.2f), want (9, 9.8)", blue, red)
	}
	st.Step(nil, Deaths{Red: 1}) // blue 9, red 9.8-1-0.2=8.6
	blue, red = st.Tickets()
	if !approx(blue, 9) || !approx(red, 8.6) {
		t.Fatalf("tickets = (%.2f, %.2f), want (9, 8.6)", blue, red)
	}
	// Syphon red down to zero by deaths; match ends immediately.
	cfg2 := testConfig()
	cfg2.InitialTickets = 2
	st2 := mustState(t, cfg2, nil, 10)
	evs := st2.Step(nil, Deaths{Blue: 1})
	if len(evs) != 0 || st2.Status() != StatusRunning {
		t.Fatalf("unexpected early finish: %+v", evs)
	}
	evs = st2.Step(nil, Deaths{Blue: 1})
	if len(evs) != 1 || evs[0].Kind != EventMatchFinished || evs[0].Winner != TeamRed || evs[0].Reason != "tickets_depleted" {
		t.Fatalf("finish events = %+v, want red tickets_depleted", evs)
	}
	res := st2.Result()
	if res.Status != StatusFinished || res.Winner != TeamRed || res.Reason != "tickets_depleted" || res.BlueTickets != 0 {
		t.Fatalf("result = %+v", res)
	}
	// Frozen after finish.
	evs = st2.Step(nil, Deaths{Red: 2})
	if len(evs) != 0 {
		t.Fatalf("finished match emitted events: %+v", evs)
	}
	blue2, red2 := st2.Tickets()
	if blue2 != 0 || red2 != 2 {
		t.Fatalf("finished state mutated: (%v, %v)", blue2, red2)
	}
}

func TestTimeLimitHigherTicketsWins(t *testing.T) {
	cfg := testConfig()
	cfg.InitialTickets = 10
	cfg.MatchDurationSeconds = 0.3 // 3 ticks @10Hz
	st := mustState(t, cfg, nil, 10)
	st.Step(nil, Deaths{})
	st.Step(nil, Deaths{Blue: 1}) // blue 9 red 10
	if st.Status() != StatusRunning {
		t.Fatal("ended before time limit")
	}
	evs := st.Step(nil, Deaths{})
	if len(evs) != 1 || evs[0].Kind != EventMatchFinished || evs[0].Winner != TeamRed || evs[0].Reason != "time_limit" {
		t.Fatalf("time limit events = %+v, want red time_limit", evs)
	}
	if st.TimeRemainingSeconds() != 0 {
		t.Fatalf("remaining = %v, want 0", st.TimeRemainingSeconds())
	}
}

func TestTimeLimitTieDrawAndOvertime(t *testing.T) {
	// Tie -> draw default.
	cfg := testConfig()
	cfg.MatchDurationSeconds = 0.2
	st := mustState(t, cfg, nil, 10)
	st.Step(nil, Deaths{})
	evs := st.Step(nil, Deaths{})
	if len(evs) != 1 || evs[0].Kind != EventMatchFinished || evs[0].Winner != TeamNeutral || evs[0].Reason != "time_limit_tie" {
		t.Fatalf("tie events = %+v, want draw", evs)
	}
	if st.Result().Winner != TeamNeutral || st.Result().Reason != "time_limit_tie" {
		t.Fatalf("tie result = %+v", st.Result())
	}

	// Tie + overtime: equal points keep tickets tied at the timer; a death in
	// overtime breaks the tie and settles the match.
	cfgOT := testConfig()
	cfgOT.MatchDurationSeconds = 0.2
	cfgOT.TieRule = TieRuleOvertime
	pts := []PointDef{
		{ID: "A", Radius: 10, InitialOwner: TeamBlue},
		{ID: "B", Radius: 10, InitialOwner: TeamRed},
	}
	ot := mustState(t, cfgOT, pts, 10)
	ot.Step(nil, Deaths{})
	evs = ot.Step(nil, Deaths{})
	if len(evs) != 0 || ot.Status() != StatusRunning || !ot.Overtime() {
		t.Fatalf("expected overtime, status=%v overtime=%v events=%+v", ot.Status(), ot.Overtime(), evs)
	}
	evs = ot.Step(nil, Deaths{Red: 1})
	if len(evs) != 1 || evs[0].Kind != EventMatchFinished || evs[0].Winner != TeamBlue || evs[0].Reason != "overtime_tickets" {
		t.Fatalf("overtime events = %+v, want blue overtime_tickets", evs)
	}
}
