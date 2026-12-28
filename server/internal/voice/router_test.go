package voice_test

import (
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/voice"
)

func pos(x, y, z float64) [3]float64 { return [3]float64{x, y, z} }

func TestSpatialDistanceFriendFoeDownedAndDead(t *testing.T) {
	cfg := voice.NormalizeConfig(voice.Config{})
	now := time.Unix(100, 0)
	speaker := voice.Player{ID: 1, Team: 1, Pos: pos(0, 0, 0), Downed: true}
	players := []voice.Player{
		speaker,
		{ID: 2, Team: 1, Pos: pos(10, 0, 0)},              // friendly within range
		{ID: 3, Team: 2, Pos: pos(0, 0, 24)},              // enemy within range
		{ID: 4, Team: 1, Pos: pos(25.1, 0, 0)},            // out of range
		{ID: 5, Team: 2, Pos: pos(12, 0, 0), Dead: true},  // dead listener allowed
	}
	active := map[uint32]time.Time{1: now}
	res := voice.SelectTargets(cfg, speaker, protocol.VoiceChannelSpatial, players, active, now)
	want := map[uint32]bool{2: true, 3: true, 5: true}
	if len(res.Targets) != len(want) {
		t.Fatalf("targets = %v, want %v", res.Targets, want)
	}
	for _, id := range res.Targets {
		if !want[id] {
			t.Fatalf("unexpected target %d in %v", id, res.Targets)
		}
	}

	// Downed speaker can speak; dead speaker is muted.
	dead := speaker
	dead.Dead = true
	if r := voice.SelectTargets(cfg, dead, protocol.VoiceChannelSpatial, players, active, now); len(r.Targets) != 0 || r.Reason != "dead" {
		t.Fatalf("dead speaker result = %+v, want reason dead", r)
	}
}

func TestSpatialNearestEightSpeakers(t *testing.T) {
	cfg := voice.NormalizeConfig(voice.Config{MaxDistance: 25, MaxSpeakersPerListener: 8})
	now := time.Unix(200, 0)
	var players []voice.Player
	players = append(players, voice.Player{ID: 100, Team: 1, Pos: pos(0, 0, 0)}) // listener
	// Speakers 1..10 at increasing distance from listener.
	for i := 1; i <= 10; i++ {
		players = append(players, voice.Player{ID: uint32(i), Team: 2, Pos: pos(float64(i), 0, 0)})
	}
	active := map[uint32]time.Time{}
	for i := 1; i <= 10; i++ {
		active[uint32(i)] = now
	}
	// Speaker 9 (distance 9) is 9th nearest -> dropped by capacity for listener 100.
	res9 := voice.SelectTargets(cfg, players[9], protocol.VoiceChannelSpatial, players, active, now)
	for _, id := range res9.Targets {
		if id == 100 {
			t.Fatalf("9th speaker should not reach listener 100: %+v", res9)
		}
	}
	if res9.CapDropped != 1 {
		t.Fatalf("9th speaker cap dropped = %d, want 1 (%+v)", res9.CapDropped, res9)
	}
	// Closest speaker 1 reaches listener 100.
	res1 := voice.SelectTargets(cfg, players[1], protocol.VoiceChannelSpatial, players, active, now)
	found := false
	for _, id := range res1.Targets {
		if id == 100 {
			found = true
		}
	}
	if !found {
		t.Fatalf("closest speaker targets = %v, missing listener 100", res1.Targets)
	}
}

func TestSquadVoiceOnlySquadMembersAnyDistance(t *testing.T) {
	cfg := voice.NormalizeConfig(voice.Config{})
	now := time.Unix(300, 0)
	speaker := voice.Player{ID: 1, Team: 1, Pos: pos(0, 0, 0), SquadID: "blue-1"}
	players := []voice.Player{
		speaker,
		{ID: 2, Team: 1, Pos: pos(1500, 0, 0), SquadID: "blue-1"}, // same squad far away
		{ID: 3, Team: 1, Pos: pos(1, 0, 0), SquadID: "blue-2"},    // other squad
		{ID: 4, Team: 2, Pos: pos(1, 0, 0), SquadID: "red-1"},     // enemy squad
	}
	res := voice.SelectTargets(cfg, speaker, protocol.VoiceChannelSquad, players, map[uint32]time.Time{}, now)
	if len(res.Targets) != 1 || res.Targets[0] != 2 {
		t.Fatalf("squad targets = %v, want [2]", res.Targets)
	}
	noSquad := speaker
	noSquad.SquadID = ""
	if r := voice.SelectTargets(cfg, noSquad, protocol.VoiceChannelSquad, players, nil, now); len(r.Targets) != 0 || r.Reason != "not_in_squad" {
		t.Fatalf("unsquadded result = %+v, want not_in_squad", r)
	}
}
