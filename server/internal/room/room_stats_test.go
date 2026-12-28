package room

import (
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func TestMatchParticipantsCaptureDeathLeaveAndKill(t *testing.T) {
	// Capture + death accounting by account id.
	r := newRulesRoom(t, []mapbake.ControlPoint{
		{ID: "A", Name: "A", Position: mapbake.Vec3{0, 0, 0}, Radius: 10},
	}, nil)
	blue, err := r.JoinWithUser(201)
	if err != nil {
		t.Fatal(err)
	}
	red, err := r.JoinWithUser(202)
	if err != nil {
		t.Fatal(err)
	}
	teleport(t, r, blue, 0, 0)
	teleport(t, r, red, 40, 40)
	for i := 0; i < 15; i++ {
		r.Step()
	}
	if pt := r.MatchPoints()[0]; pt.Owner != 1 {
		t.Fatalf("point not captured: %+v", pt)
	}
	bp, ok := r.ParticipantStats(201)
	if !ok || bp.Captures != 1 || bp.Score != scorePerCapture || bp.Team != TeamBlue {
		t.Fatalf("blue participant after capture = %+v ok=%v", bp, ok)
	}
	// Death transition records deaths for the victim's account.
	r.SetPlayerVitals(blue, 0, 0)
	if err := r.RequestMedicalAction(blue, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("GiveUp: %v", err)
	}
	r.Step()
	bp, _ = r.ParticipantStats(201)
	if bp.Deaths != 1 {
		t.Fatalf("blue deaths = %d, want 1", bp.Deaths)
	}
	// Leaving the room keeps the participant in the match report.
	r.Leave(red)
	parts := r.MatchParticipants()
	if len(parts) != 2 || parts[0].UserID != 201 || parts[1].UserID != 202 {
		t.Fatalf("participants after leave = %+v", parts)
	}

}

func TestMatchParticipantsKillCredit(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	r := newCombatRoom(t, reg, nil, nil)
	shooter, err := r.JoinWithUser(301)
	if err != nil {
		t.Fatal(err)
	}
	target, err := r.JoinWithUser(302)
	if err != nil {
		t.Fatal(err)
	}
	r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.TeleportPlayer(target, mapbake.Vec3{0, 0, -10}, 0, 0)
	r.SetPlayerVitals(target, 10, 0) // one body shot kills
	if err := r.SubmitInput(shooter, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonFire}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 10; i++ {
		r.Step()
	}
	if err := r.RequestMedicalAction(target, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("GiveUp: %v", err)
	}
	r.Step()
	sp, _ := r.ParticipantStats(301)
	tp, _ := r.ParticipantStats(302)
	if sp.Kills != 1 || sp.Score != scorePerKill {
		t.Fatalf("shooter participant = %+v, want 1 kill / %d score", sp, scorePerKill)
	}
	if tp.Deaths != 1 {
		t.Fatalf("target participant = %+v, want 1 death", tp)
	}
}
