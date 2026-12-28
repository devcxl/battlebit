package protocol

import (
	"encoding/hex"
	"errors"
	"math"
	"testing"
)

func TestProtocolVersionStrictMismatch(t *testing.T) {
	req := Handshake{
		Version: ProtocolVersion + 1, AccessToken: "test-access-token",
		ClientVersion: "0.2.0",
	}
	ack, err := NegotiateHandshake(req, 1704067200000)
	if err == nil {
		t.Fatal("expected protocol version mismatch error")
	}
	var perr *ProtocolError
	if !errors.As(err, &perr) {
		t.Fatalf("error type = %T, want *ProtocolError", err)
	}
	if perr.Code != ErrorProtocolVersionMismatch {
		t.Fatalf("error code = %d, want %d", perr.Code, ErrorProtocolVersionMismatch)
	}
	if ack.Accepted {
		t.Fatal("ack must not accept mismatched version")
	}
	if ack.ErrorCode != ErrorProtocolVersionMismatch {
		t.Fatalf("ack.errorCode = %d, want %d", ack.ErrorCode, ErrorProtocolVersionMismatch)
	}
	if ack.ProtocolVersion != ProtocolVersion {
		t.Fatalf("ack.protocolVersion = %d, want %d", ack.ProtocolVersion, ProtocolVersion)
	}
	if ack.Message != "protocol version mismatch: client=2 server=1" {
		t.Fatalf("ack.message = %q", ack.Message)
	}
	// The rejection frame itself must round-trip so the server can send it.
	raw := EncodeHandshakeAck(ack)
	dec, err := DecodeHandshakeAck(raw)
	if err != nil {
		t.Fatalf("decode ack: %v", err)
	}
	if dec != ack {
		t.Fatalf("decoded ack = %+v, want %+v", dec, ack)
	}
}

func TestHandshakeAcceptAndAuthPlaceholder(t *testing.T) {
	ack, err := NegotiateHandshake(Handshake{
		Version: ProtocolVersion, AccessToken: "test-access-token", ClientVersion: "0.2.0",
	}, 1704067200000)
	if err != nil {
		t.Fatalf("negotiate: %v", err)
	}
	if !ack.Accepted || ack.ErrorCode != ErrorOK || ack.ProtocolVersion != ProtocolVersion {
		t.Fatalf("unexpected ack: %+v", ack)
	}

	ack, err = NegotiateHandshake(Handshake{Version: ProtocolVersion}, 1704067200000)
	if err == nil {
		t.Fatal("missing token must be rejected")
	}
	var perr *ProtocolError
	if !errors.As(err, &perr) || perr.Code != ErrorAuthenticationFailed {
		t.Fatalf("error = %v, want auth failure ProtocolError", err)
	}
	if ack.Accepted || ack.ErrorCode != ErrorAuthenticationFailed {
		t.Fatalf("unexpected ack: %+v", ack)
	}
}

func TestSquadMessageAndEventNumbersAppendOnly(t *testing.T) {
	if MessageDestructionState != 12 || MessageLoadoutRequest != 13 || MessageLoadoutState != 14 ||
		MessageSquadState != 15 || MessageSquadRequest != 16 {
		t.Fatalf("message numbers changed: %d %d %d %d %d",
			MessageDestructionState, MessageLoadoutRequest, MessageLoadoutState, MessageSquadState, MessageSquadRequest)
	}
	if EventStructureCollapsed != 20 || EventPlayerLoadoutChanged != 21 || EventSquadJoined != 22 ||
		EventSquadLeft != 23 || EventSquadLeaderChanged != 24 || EventSquadRequestDenied != 25 {
		t.Fatalf("event numbers changed: %d %d %d %d %d %d",
			EventStructureCollapsed, EventPlayerLoadoutChanged, EventSquadJoined, EventSquadLeft,
			EventSquadLeaderChanged, EventSquadRequestDenied)
	}
}

func TestErrorCodesAreStable(t *testing.T) {
	if ErrorOK != 0 || ErrorProtocolVersionMismatch != 1 || ErrorAuthenticationFailed != 2 {
		t.Fatalf("error codes changed: %d %d %d", ErrorOK, ErrorProtocolVersionMismatch, ErrorAuthenticationFailed)
	}
}

func TestCameraAngleConvention(t *testing.T) {
	// yaw=0 faces -Z; yaw=+90deg should round-trip via the wire and stay positive.
	if got := decodeYaw(encodeYaw(0)); math.Abs(got) > 1e-4 {
		t.Fatalf("yaw 0 decoded as %f", got)
	}
	tests := []float64{math.Pi / 2, -math.Pi / 2, math.Pi, -math.Pi, 0, 1.25, -2.75}
	for _, yaw := range tests {
		q := encodeYaw(yaw)
		got := decodeYaw(q)
		diff := math.Abs(decodeYaw(encodeYaw(got - yaw)))
		if diff > 2*math.Pi/float64(YawSteps) {
			t.Fatalf("yaw %f -> q %d -> %f (diff %f)", yaw, q, got, diff)
		}
		if encodeYaw(got) != q {
			t.Fatalf("yaw re-encode unstable: %f -> %d -> %f -> %d", yaw, q, got, encodeYaw(got))
		}
	}

	// pitch clamps to +/-89 degrees and stays idempotent at the limit.
	maxPitch := 89 * math.Pi / 180
	if got := decodePitch(encodePitch(math.Pi / 2)); math.Abs(got-maxPitch) > 1e-4 {
		t.Fatalf("pitch clamp decoded %f, want %f", got, maxPitch)
	}
	if got := decodePitch(encodePitch(-math.Pi)); math.Abs(got+maxPitch) > 1e-4 {
		t.Fatalf("negative pitch clamp decoded %f, want %f", got, -maxPitch)
	}
	if encodePitch(decodePitch(encodePitch(maxPitch))) != encodePitch(maxPitch) {
		t.Fatal("pitch limit is not idempotent")
	}
}

func TestSnapshotDeltaRoundTrip(t *testing.T) {
	base := Snapshot{
		Tick: 10,
		Entities: []EntityState{
			{ID: 1, Pos: Vec3{X: 1, Y: 2, Z: 3}, Health: 100, Team: 1},
			{ID: 2, Pos: Vec3{X: 4, Y: 5, Z: 6}, Health: 80, Team: 2},
		},
	}
	next := Snapshot{
		Tick: 20,
		Entities: []EntityState{
			{ID: 1, Pos: Vec3{X: 1, Y: 2, Z: 3}, Health: 60, Team: 1},
			{ID: 3, Pos: Vec3{X: 7, Y: 8, Z: 9}, Health: 100, Team: 1},
		},
		Removed: []uint32{2},
	}
	wire, err := EncodeSnapshotDelta(base, next)
	if err != nil {
		t.Fatalf("encode delta: %v", err)
	}
	keyframeBytes := EncodeSnapshot(base)
	if len(wire) > len(keyframeBytes) {
		t.Fatalf("delta (%d bytes) should be smaller than keyframe (%d bytes)", len(wire), len(keyframeBytes))
	}
	decoded, err := DecodeSnapshot(wire, &base)
	if err != nil {
		t.Fatalf("decode delta: %v", err)
	}
	if decoded.Tick != 20 || len(decoded.Entities) != 2 {
		t.Fatalf("decoded delta = %+v", decoded)
	}
	if len(decoded.Removed) != 1 || decoded.Removed[0] != 2 {
		t.Fatalf("removed = %v, want [2]", decoded.Removed)
	}
	if decoded.Entities[0].Health != 60 || decoded.Entities[1].ID != 3 {
		t.Fatalf("decoded entities = %+v", decoded.Entities)
	}
	reWire, err := EncodeSnapshotDelta(base, decoded)
	if err != nil {
		t.Fatalf("re-encode delta: %v", err)
	}
	if hex.EncodeToString(reWire) != hex.EncodeToString(wire) {
		t.Fatalf("delta re-encode mismatch\n got %x\nwant %x", reWire, wire)
	}

	if _, err := DecodeSnapshot(wire, nil); err == nil {
		t.Fatal("delta without baseline must fail")
	}
	wrongBase := base
	wrongBase.Tick = 11
	if _, err := DecodeSnapshot(wire, &wrongBase); err == nil {
		t.Fatal("delta with wrong baseline tick must fail")
	}
}

func TestDecodeRejectsWrongMessageTypeAndTruncation(t *testing.T) {
	if _, err := DecodeInput(EncodeHandshake(Handshake{Version: 1})); err == nil {
		t.Fatal("DecodeInput should reject wrong message type")
	}
	full := EncodeInput(ClientInput{Seq: 1, MoveZ: -1})
	if _, err := DecodeInput(full[:len(full)-1]); err == nil {
		t.Fatal("DecodeInput should reject truncated frame")
	}
	if _, err := DecodeSnapshot([]byte{byte(MessageSnapshot), 0x00}, nil); err == nil {
		t.Fatal("DecodeSnapshot should reject truncated frame")
	}
	if _, err := DecodeEvent([]byte{byte(MessageError)}); err == nil {
		t.Fatal("DecodeEvent should reject wrong message type")
	}
}

func TestAuthorityStateRoundTripAndRejectTrailing(t *testing.T) {
	st := AuthorityState{
		Tick: 10, PlayerID: 3, LastProcessedSeq: 99,
		Pos: Vec3{X: 1.25, Y: 0.5, Z: -2.75},
		Vel: Vec3{X: 0, Y: 0, Z: -4.5},
		Yaw: 1.5, Pitch: -0.25,
		Flags: AuthorityFlagGrounded, Stamina: 42,
	}
	wire := EncodeAuthorityState(st)
	dec, err := DecodeAuthorityState(wire)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if dec.Tick != st.Tick || dec.PlayerID != st.PlayerID || dec.LastProcessedSeq != st.LastProcessedSeq ||
		dec.Flags != st.Flags || dec.Stamina != st.Stamina {
		t.Fatalf("header mismatch: %+v vs %+v", dec, st)
	}
	if math.Abs(dec.Pos.X-st.Pos.X) > 0.02 || math.Abs(dec.Pos.Z-st.Pos.Z) > 0.02 ||
		math.Abs(dec.Vel.Z-st.Vel.Z) > 0.01 || math.Abs(dec.Yaw-st.Yaw) > 0.01 {
		t.Fatalf("payload mismatch: %+v vs %+v", dec, st)
	}
	if _, err := DecodeAuthorityState(append(append([]byte(nil), wire...), 0)); err == nil {
		t.Fatal("expected trailing bits to be rejected")
	}
	if _, err := DecodeAuthorityState(wire[:len(wire)-1]); err == nil {
		t.Fatal("expected truncated authority state to be rejected")
	}
}

func TestDecodeInputRejectsTrailingPositionPayload(t *testing.T) {
	frame := EncodeInput(ClientInput{Seq: 1, ClientTick: 1, MoveZ: -1})
	tampered := append(append([]byte(nil), frame...), 0x01, 0x02, 0x03)
	if _, err := DecodeInput(tampered); err == nil {
		t.Fatal("expected trailing bytes (position payload) to be rejected")
	}
}

func TestSnapshotAckRoundTripAndHeader(t *testing.T) {
	ack := SnapshotAck{Tick: 1234, Flags: SnapshotAckFlagKeyframeRequest}
	wire := EncodeSnapshotAck(ack)
	if len(wire) != 6 {
		t.Fatalf("snapshot ack length = %d, want 6", len(wire))
	}
	dec, err := DecodeSnapshotAck(wire)
	if err != nil {
		t.Fatalf("decode ack: %v", err)
	}
	if dec != ack {
		t.Fatalf("decoded ack = %+v, want %+v", dec, ack)
	}
	if _, err := DecodeSnapshotAck(wire[:len(wire)-1]); err == nil {
		t.Fatal("truncated snapshot ack must fail")
	}
	if _, err := DecodeSnapshotAck(append(append([]byte(nil), wire...), 0)); err == nil {
		t.Fatal("snapshot ack with trailing bits must fail")
	}
	if _, err := DecodeSnapshotAck([]byte{byte(MessageSnapshot)}); err == nil {
		t.Fatal("wrong message type must fail")
	}

	keyframe := EncodeSnapshot(Snapshot{Tick: 42})
	tick, base, err := SnapshotHeader(keyframe)
	if err != nil || tick != 42 || base != 0 {
		t.Fatalf("keyframe header tick=%d base=%d err=%v", tick, base, err)
	}
	baseSnap := Snapshot{Tick: 42, Entities: []EntityState{{ID: 1, Health: 100}}}
	next := Snapshot{Tick: 43, Entities: []EntityState{{ID: 1, Health: 90}}}
	delta, err := EncodeSnapshotDelta(baseSnap, next)
	if err != nil {
		t.Fatalf("encode delta: %v", err)
	}
	tick, base, err = SnapshotHeader(delta)
	if err != nil || tick != 43 || base != 42 {
		t.Fatalf("delta header tick=%d base=%d err=%v", tick, base, err)
	}
	if _, _, err := SnapshotHeader([]byte{byte(MessageError)}); err == nil {
		t.Fatal("SnapshotHeader must reject wrong message type")
	}
}

func TestDestructionStateRoundTripAndValidation(t *testing.T) {
	st := DestructionState{
		Tick:       42,
		PartStates: []uint8{0, 1, 2, 3, 1},
		PartHP:     []uint32{500, 320, 0, 0, 210},
		Rubble: []RubbleBox{
			{ID: "rubble/a/0", InstanceID: "a", MinX: -1, MinY: 0, MinZ: -2, MaxX: 1, MaxY: 0.6, MaxZ: 2},
		},
	}
	wire, err := EncodeDestructionState(st)
	if err != nil {
		t.Fatalf("encode: %v", err)
	}
	if MessageTypeOf(wire) != MessageDestructionState {
		t.Fatalf("message type = %d, want %d", MessageTypeOf(wire), MessageDestructionState)
	}
	dec, err := DecodeDestructionState(wire)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if dec.Tick != st.Tick || len(dec.PartStates) != 5 || len(dec.PartHP) != 5 || len(dec.Rubble) != 1 {
		t.Fatalf("decoded = %+v", dec)
	}
	for i := range st.PartStates {
		if dec.PartStates[i] != st.PartStates[i] || dec.PartHP[i] != st.PartHP[i] {
			t.Fatalf("part %d = (%d,%d), want (%d,%d)", i, dec.PartStates[i], dec.PartHP[i], st.PartStates[i], st.PartHP[i])
		}
	}
	re, err := EncodeDestructionState(dec)
	if err != nil || hex.EncodeToString(re) != hex.EncodeToString(wire) {
		t.Fatalf("re-encode mismatch err=%v", err)
	}
	if _, err := EncodeDestructionState(DestructionState{PartStates: []uint8{1}}); err == nil {
		t.Fatal("mismatched partStates/partHP must fail")
	}
	if _, err := EncodeDestructionState(DestructionState{PartStates: []uint8{4}, PartHP: []uint32{1}}); err == nil {
		t.Fatal("invalid part state value must fail")
	}
	if _, err := DecodeDestructionState(wire[:len(wire)-3]); err == nil {
		t.Fatal("truncated frame must fail")
	}
	if _, err := DecodeDestructionState(append([]byte{byte(MessageEvent)}, wire[1:]...)); err == nil {
		t.Fatal("wrong message type must fail")
	}
}
