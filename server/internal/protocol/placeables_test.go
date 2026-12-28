package protocol

import "testing"

func TestPlaceablesCommandValidation(t *testing.T) {
	if err := ValidatePlaceablesCommand(PlaceablesCommand{Action: PlaceableActionPlace, Kind: "c4"}); err != nil {
		t.Fatalf("valid place command rejected: %v", err)
	}
	if err := ValidatePlaceablesCommand(PlaceablesCommand{Action: PlaceableActionDetonate}); err != nil {
		t.Fatalf("valid detonate command rejected: %v", err)
	}
	if err := ValidatePlaceablesCommand(PlaceablesCommand{Action: PlaceableActionPlace}); err == nil {
		t.Fatal("expected place command without kind to be rejected")
	}
	if err := ValidatePlaceablesCommand(PlaceablesCommand{Action: 99}); err == nil {
		t.Fatal("expected unknown action to be rejected")
	}
}

func TestPlaceablesDecodeRejectsWrongFrameType(t *testing.T) {
	input := EncodeInput(ClientInput{Seq: 1, ClientTick: 1})
	if _, err := DecodePlaceablesCommand(input); err == nil {
		t.Fatal("expected wrong frame type to fail command decode")
	}
	if _, err := DecodePlaceablesState(input); err == nil {
		t.Fatal("expected wrong frame type to fail state decode")
	}
	frame := EncodePlaceablesState(PlaceablesState{Tick: 5})
	if _, err := DecodePlaceablesState(frame); err != nil {
		t.Fatalf("decode empty placeables state: %v", err)
	}
}
