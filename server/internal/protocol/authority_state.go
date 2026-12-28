package protocol

import "fmt"

// AuthorityStateFlags bitmask carried in AuthorityState.Flags.
const (
	AuthorityFlagGrounded  uint16 = 1 << 0
	AuthorityFlagSprinting uint16 = 1 << 1
	// Appended T13 combat flags (shared by AuthorityState and Snapshot entities).
	AuthorityFlagDead      uint16 = 1 << 2
	AuthorityFlagADS       uint16 = 1 << 3
	AuthorityFlagReloading uint16 = 1 << 4
	AuthorityFlagSwitching uint16 = 1 << 5
	// T30 riding flag (occupant position is driven by the vehicle seat).
	AuthorityFlagRiding uint16 = 1 << 6
	// T20 appended: downed/bleeding but not finally dead.
	AuthorityFlagDowned uint16 = 1 << 7
	// T25 special equipment flags (append-only bits 8..9).
	AuthorityFlagShield  uint16 = 1 << 8
	AuthorityFlagGrapple uint16 = 1 << 9
)

// Snapshot EntityState.Flags uses the same bit definitions as AuthorityState.
const (
	EntityFlagGrounded  = AuthorityFlagGrounded
	EntityFlagSprinting = AuthorityFlagSprinting
	EntityFlagDead      = AuthorityFlagDead
	EntityFlagADS       = AuthorityFlagADS
	EntityFlagReloading = AuthorityFlagReloading
	EntityFlagSwitching = AuthorityFlagSwitching
	EntityFlagRiding    = AuthorityFlagRiding
	EntityFlagDowned    = AuthorityFlagDowned
	EntityFlagShield    = AuthorityFlagShield
	EntityFlagGrapple   = AuthorityFlagGrapple
)

// AuthorityState is the authoritative movement state of one player together
// with the last client input sequence that the server has processed. It is
// sent to the owning client for prediction reconciliation.
//
// Wire layout (280 bits, LSB-first):
//
//	type 8 | tick 32 | playerId 32 | lastProcessedSeq 32
//	| posX 24 | posY 24 | posZ 24 | velX 16 | velY 16 | velZ 16
//	| yaw 16 | pitch 16 | flags 16 | stamina 8
type AuthorityState struct {
	Tick             uint32  `json:"tick"`
	PlayerID         uint32  `json:"playerId"`
	LastProcessedSeq uint32  `json:"lastProcessedSeq"`
	Pos              Vec3    `json:"pos"`
	Vel              Vec3    `json:"vel"`
	Yaw              float64 `json:"yaw"`
	Pitch            float64 `json:"pitch"`
	Flags            uint16  `json:"flags"`
	Stamina          uint8   `json:"stamina"`
}

// EncodeAuthorityState encodes an authority state frame (including its type byte).
func EncodeAuthorityState(s AuthorityState) []byte {
	w := &bitWriter{}
	w.writeBits(uint64(MessageAuthorityState), 8)
	w.writeBits(uint64(s.Tick), 32)
	w.writeBits(uint64(s.PlayerID), 32)
	w.writeBits(uint64(s.LastProcessedSeq), 32)
	w.writeSigned(quantizePosition(s.Pos.X), PositionBits)
	w.writeSigned(quantizePosition(s.Pos.Y), PositionBits)
	w.writeSigned(quantizePosition(s.Pos.Z), PositionBits)
	w.writeSigned(quantizeVelocity(s.Vel.X), VelocityBits)
	w.writeSigned(quantizeVelocity(s.Vel.Y), VelocityBits)
	w.writeSigned(quantizeVelocity(s.Vel.Z), VelocityBits)
	w.writeBits(uint64(encodeYaw(s.Yaw)), AngleBits)
	w.writeBits(uint64(encodePitch(s.Pitch)), AngleBits)
	w.writeBits(uint64(s.Flags), 16)
	w.writeBits(uint64(s.Stamina), 8)
	return w.bytes()
}

// DecodeAuthorityState decodes an authority state frame (including its type byte).
func DecodeAuthorityState(data []byte) (AuthorityState, error) {
	if len(data) == 0 || MessageType(data[0]) != MessageAuthorityState {
		return AuthorityState{}, fmt.Errorf("not an authority state message")
	}
	r := &bitReader{data: data}
	if _, err := r.readBits(8); err != nil {
		return AuthorityState{}, err
	}
	var s AuthorityState
	v, err := r.readBits(32)
	if err != nil {
		return AuthorityState{}, err
	}
	s.Tick = uint32(v)
	v, err = r.readBits(32)
	if err != nil {
		return AuthorityState{}, err
	}
	s.PlayerID = uint32(v)
	v, err = r.readBits(32)
	if err != nil {
		return AuthorityState{}, err
	}
	s.LastProcessedSeq = uint32(v)
	px, err := r.readSigned(PositionBits)
	if err != nil {
		return AuthorityState{}, err
	}
	py, err := r.readSigned(PositionBits)
	if err != nil {
		return AuthorityState{}, err
	}
	pz, err := r.readSigned(PositionBits)
	if err != nil {
		return AuthorityState{}, err
	}
	s.Pos = Vec3{X: dequantizePosition(px), Y: dequantizePosition(py), Z: dequantizePosition(pz)}
	vx, err := r.readSigned(VelocityBits)
	if err != nil {
		return AuthorityState{}, err
	}
	vy, err := r.readSigned(VelocityBits)
	if err != nil {
		return AuthorityState{}, err
	}
	vz, err := r.readSigned(VelocityBits)
	if err != nil {
		return AuthorityState{}, err
	}
	s.Vel = Vec3{X: dequantizeVelocity(vx), Y: dequantizeVelocity(vy), Z: dequantizeVelocity(vz)}
	yawBits, err := r.readBits(AngleBits)
	if err != nil {
		return AuthorityState{}, err
	}
	s.Yaw = decodeYaw(uint16(yawBits))
	pitchBits, err := r.readBits(AngleBits)
	if err != nil {
		return AuthorityState{}, err
	}
	s.Pitch = decodePitch(uint16(pitchBits))
	flags, err := r.readBits(16)
	if err != nil {
		return AuthorityState{}, err
	}
	s.Flags = uint16(flags)
	stamina, err := r.readBits(8)
	if err != nil {
		return AuthorityState{}, err
	}
	s.Stamina = uint8(stamina)
	if r.bitPos != len(data)*8 {
		return AuthorityState{}, fmt.Errorf("trailing %d bits in authority state", len(data)*8-r.bitPos)
	}
	return s, nil
}
