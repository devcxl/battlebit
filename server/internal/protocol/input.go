package protocol

import "fmt"

// ClientInput is the high-frequency upstream input sampled by the client.
// Forward movement is along the yaw direction (yaw=0 faces -Z).
type ClientInput struct {
	Seq        uint32  `json:"seq"`
	ClientTick uint32  `json:"clientTick"`
	MoveX      float64 `json:"moveX"` // strafe in [-1, 1]
	MoveZ      float64 `json:"moveZ"` // forward/back in [-1, 1], -1 = forward
	Yaw        float64 `json:"yaw"`   // radians, 0 faces -Z
	Pitch      float64 `json:"pitch"` // radians, clamped to +/-89 degrees
	Buttons    uint16  `json:"buttons"`
}

// Button bitmask for ClientInput.Buttons.
const (
	ButtonFire uint16 = 1 << iota
	ButtonADS
	ButtonJump
	ButtonCrouch
	ButtonProne
	ButtonReload
	ButtonSwitchWeapon
	ButtonInteract
	ButtonSprint
	ButtonUseGadget
	// Appended T13 combat actions (same 16-bit buttons field, append-only).
	ButtonWeaponSlot1
	ButtonWeaponSlot2
)

// Input wire layout (104 bits, LSB-first bit packing):
//
//	type 8 | seq 32 | clientTick 32 | moveX 8 | moveZ 8 | yaw 16 | pitch 16 | buttons 16
func EncodeInput(in ClientInput) []byte {
	w := &bitWriter{}
	w.writeBits(uint64(MessageClientInput), 8)
	w.writeBits(uint64(in.Seq), 32)
	w.writeBits(uint64(in.ClientTick), 32)
	w.writeSigned(quantizeMove(in.MoveX), 8)
	w.writeSigned(quantizeMove(in.MoveZ), 8)
	w.writeBits(uint64(encodeYaw(in.Yaw)), AngleBits)
	w.writeBits(uint64(encodePitch(in.Pitch)), AngleBits)
	w.writeBits(uint64(in.Buttons), 16)
	return w.bytes()
}

// DecodeInput decodes a client input frame (including the leading type byte).
func DecodeInput(data []byte) (ClientInput, error) {
	if len(data) == 0 || MessageType(data[0]) != MessageClientInput {
		return ClientInput{}, fmt.Errorf("not a client input message")
	}
	r := &bitReader{data: data}
	if _, err := r.readBits(8); err != nil {
		return ClientInput{}, err
	}
	var in ClientInput
	seq, err := r.readBits(32)
	if err != nil {
		return ClientInput{}, err
	}
	in.Seq = uint32(seq)
	tick, err := r.readBits(32)
	if err != nil {
		return ClientInput{}, err
	}
	in.ClientTick = uint32(tick)
	mx, err := r.readSigned(8)
	if err != nil {
		return ClientInput{}, err
	}
	in.MoveX = dequantizeMove(mx)
	mz, err := r.readSigned(8)
	if err != nil {
		return ClientInput{}, err
	}
	in.MoveZ = dequantizeMove(mz)
	yaw, err := r.readBits(AngleBits)
	if err != nil {
		return ClientInput{}, err
	}
	in.Yaw = decodeYaw(uint16(yaw))
	pitch, err := r.readBits(AngleBits)
	if err != nil {
		return ClientInput{}, err
	}
	in.Pitch = decodePitch(uint16(pitch))
	buttons, err := r.readBits(16)
	if err != nil {
		return ClientInput{}, err
	}
	in.Buttons = uint16(buttons)
	if r.bitPos != len(data)*8 {
		return ClientInput{}, fmt.Errorf("trailing %d bits in client input", len(data)*8-r.bitPos)
	}
	return in, nil
}
