package protocol

import "math"

// Medical action codes carried in MedicalRequest.Action.
const (
	MedicalActionDragToggle    uint32 = 0 // toggle drag of targetId (0 = auto nearest downed teammate)
	MedicalActionReleaseDrag   uint32 = 1
	MedicalActionBandageSelf   uint32 = 2
	MedicalActionRevive        uint32 = 3
	MedicalActionGiveUp        uint32 = 4
	MedicalActionMedicKitUse   uint32 = 5 // toggle sustained Medic Kit heal
	MedicalActionMedicKitPlace uint32 = 6 // place a deployable healing pack
	MedicalActionCancel        uint32 = 7 // cancel current medical action / kit channel
)

// Current medical action values carried in MedicalState.Action.
const (
	MedicalActionNone     uint32 = 0
	MedicalActionHealing  uint32 = 1 // bandage self-heal in progress
	MedicalActionReviving uint32 = 2 // reviving ActionTargetId in progress
)

// MedicalRequest asks the server to perform a medical interaction (T20,
// append-only message type 17).
//
// Protobuf fields:
//
//	1 action uint32
//	2 target_id uint32
type MedicalRequest struct {
	Action   uint32 `json:"action"`
	TargetID uint32 `json:"targetId"`
}

// MedicalKitState describes one deployed healing pack in MedicalState.Kits.
//
// Protobuf fields:
//
//	1 id uint32
//	2 owner_id uint32
//	3 team uint32
//	4 pos_x double
//	5 pos_y double
//	6 pos_z double
//	7 health uint32
//	8 max_health uint32
//	9 remaining_ms uint32
//	10 radius double
type MedicalKitState struct {
	ID          uint32  `json:"id"`
	OwnerID     uint32  `json:"ownerId"`
	Team        uint32  `json:"team"`
	PosX        float64 `json:"posX"`
	PosY        float64 `json:"posY"`
	PosZ        float64 `json:"posZ"`
	Health      uint32  `json:"health"`
	MaxHealth   uint32  `json:"maxHealth"`
	RemainingMs uint32  `json:"remainingMs"`
	Radius      float64 `json:"radius"`
}

// MedicalState is the personalized authoritative medical/downed state sent to
// a player (T20 append-only message type 18).
//
// Protobuf fields:
//
//	1 tick uint32
//	2 player_id uint32
//	3 downed bool
//	4 dead bool
//	5 health uint32
//	6 max_health uint32
//	7 bleeding_remaining_ms uint32
//	8 bandages uint32
//	9 max_bandages uint32
//	10 bandage_cooldown_ms uint32
//	11 action uint32 (0 none / 1 bandage self / 2 revive)
//	12 action_target_id uint32
//	13 action_progress double (0..1)
//	14 being_revived_by uint32
//	15 revive_progress double (0..1)
//	16 dragged_by uint32
//	17 dragging_target_id uint32
//	18 medic_kit_active bool
//	19 medic_kit_remaining_ms uint32
//	20 medic_kit_cooldown_ms uint32
//	21 medic_kit_place_cooldown_ms uint32
//	22 kits repeated MedicalKitState
//	23 can_give_up bool
type MedicalState struct {
	Tick                    uint32            `json:"tick"`
	PlayerID                uint32            `json:"playerId"`
	Downed                  bool              `json:"downed"`
	Dead                    bool              `json:"dead"`
	Health                  uint32            `json:"health"`
	MaxHealth               uint32            `json:"maxHealth"`
	BleedingRemainingMs     uint32            `json:"bleedingRemainingMs"`
	Bandages                uint32            `json:"bandages"`
	MaxBandages             uint32            `json:"maxBandages"`
	BandageCooldownMs       uint32            `json:"bandageCooldownMs"`
	Action                  uint32            `json:"action"`
	ActionTargetID          uint32            `json:"actionTargetId"`
	ActionProgress          float64           `json:"actionProgress"`
	BeingRevivedBy          uint32            `json:"beingRevivedBy"`
	ReviveProgress          float64           `json:"reviveProgress"`
	DraggedBy               uint32            `json:"draggedBy"`
	DraggingTargetID        uint32            `json:"draggingTargetId"`
	MedicKitActive          bool              `json:"medicKitActive"`
	MedicKitRemainingMs     uint32            `json:"medicKitRemainingMs"`
	MedicKitCooldownMs      uint32            `json:"medicKitCooldownMs"`
	MedicKitPlaceCooldownMs uint32            `json:"medicKitPlaceCooldownMs"`
	Kits                    []MedicalKitState `json:"kits"`
	CanGiveUp               bool              `json:"canGiveUp"`
}

func encodeMedicalKit(k MedicalKitState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, k.ID)
	payload = appendUint32Field(payload, 2, k.OwnerID)
	payload = appendUint32Field(payload, 3, k.Team)
	payload = appendDoubleField(payload, 4, k.PosX)
	payload = appendDoubleField(payload, 5, k.PosY)
	payload = appendDoubleField(payload, 6, k.PosZ)
	payload = appendUint32Field(payload, 7, k.Health)
	payload = appendUint32Field(payload, 8, k.MaxHealth)
	payload = appendUint32Field(payload, 9, k.RemainingMs)
	payload = appendDoubleField(payload, 10, k.Radius)
	return payload
}

func decodeMedicalKit(data []byte) (MedicalKitState, error) {
	var k MedicalKitState
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return k, err
		}
		switch field {
		case 1, 2, 3, 7, 8, 9:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return k, err
			}
			v, err := r.readVarint()
			if err != nil {
				return k, err
			}
			u := uint32(v)
			switch field {
			case 1:
				k.ID = u
			case 2:
				k.OwnerID = u
			case 3:
				k.Team = u
			case 7:
				k.Health = u
			case 8:
				k.MaxHealth = u
			case 9:
				k.RemainingMs = u
			}
		case 4, 5, 6, 10:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return k, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return k, err
			}
			f := math.Float64frombits(v)
			switch field {
			case 4:
				k.PosX = f
			case 5:
				k.PosY = f
			case 6:
				k.PosZ = f
			case 10:
				k.Radius = f
			}
		default:
			if err := r.skip(wire); err != nil {
				return k, err
			}
		}
	}
	return k, nil
}

// EncodeMedicalRequest encodes a MedicalRequest frame (including type byte).
func EncodeMedicalRequest(req MedicalRequest) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, req.Action)
	payload = appendUint32Field(payload, 2, req.TargetID)
	return frame(MessageMedicalRequest, payload)
}

// DecodeMedicalRequest decodes a MedicalRequest frame.
func DecodeMedicalRequest(data []byte) (MedicalRequest, error) {
	payload, err := unframe(data, MessageMedicalRequest)
	if err != nil {
		return MedicalRequest{}, err
	}
	var req MedicalRequest
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return req, err
		}
		switch field {
		case 1, 2:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return req, err
			}
			v, err := r.readVarint()
			if err != nil {
				return req, err
			}
			if field == 1 {
				req.Action = uint32(v)
			} else {
				req.TargetID = uint32(v)
			}
		default:
			if err := r.skip(wire); err != nil {
				return req, err
			}
		}
	}
	return req, nil
}

// EncodeMedicalState encodes a MedicalState frame (including type byte).
func EncodeMedicalState(s MedicalState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, s.Tick)
	payload = appendUint32Field(payload, 2, s.PlayerID)
	payload = appendBoolField(payload, 3, s.Downed)
	payload = appendBoolField(payload, 4, s.Dead)
	payload = appendUint32Field(payload, 5, s.Health)
	payload = appendUint32Field(payload, 6, s.MaxHealth)
	payload = appendUint32Field(payload, 7, s.BleedingRemainingMs)
	payload = appendUint32Field(payload, 8, s.Bandages)
	payload = appendUint32Field(payload, 9, s.MaxBandages)
	payload = appendUint32Field(payload, 10, s.BandageCooldownMs)
	payload = appendUint32Field(payload, 11, s.Action)
	payload = appendUint32Field(payload, 12, s.ActionTargetID)
	payload = appendDoubleField(payload, 13, s.ActionProgress)
	payload = appendUint32Field(payload, 14, s.BeingRevivedBy)
	payload = appendDoubleField(payload, 15, s.ReviveProgress)
	payload = appendUint32Field(payload, 16, s.DraggedBy)
	payload = appendUint32Field(payload, 17, s.DraggingTargetID)
	payload = appendBoolField(payload, 18, s.MedicKitActive)
	payload = appendUint32Field(payload, 19, s.MedicKitRemainingMs)
	payload = appendUint32Field(payload, 20, s.MedicKitCooldownMs)
	payload = appendUint32Field(payload, 21, s.MedicKitPlaceCooldownMs)
	for _, k := range s.Kits {
		payload = appendMessageField(payload, 22, encodeMedicalKit(k))
	}
	payload = appendBoolField(payload, 23, s.CanGiveUp)
	return frame(MessageMedicalState, payload)
}

// DecodeMedicalState decodes a MedicalState frame.
func DecodeMedicalState(data []byte) (MedicalState, error) {
	payload, err := unframe(data, MessageMedicalState)
	if err != nil {
		return MedicalState{}, err
	}
	var s MedicalState
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1, 2, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 17, 19, 20, 21:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			u := uint32(v)
			switch field {
			case 1:
				s.Tick = u
			case 2:
				s.PlayerID = u
			case 5:
				s.Health = u
			case 6:
				s.MaxHealth = u
			case 7:
				s.BleedingRemainingMs = u
			case 8:
				s.Bandages = u
			case 9:
				s.MaxBandages = u
			case 10:
				s.BandageCooldownMs = u
			case 11:
				s.Action = u
			case 12:
				s.ActionTargetID = u
			case 14:
				s.BeingRevivedBy = u
			case 16:
				s.DraggedBy = u
			case 17:
				s.DraggingTargetID = u
			case 19:
				s.MedicKitRemainingMs = u
			case 20:
				s.MedicKitCooldownMs = u
			case 21:
				s.MedicKitPlaceCooldownMs = u
			}
		case 3, 4, 18, 23:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			switch field {
			case 3:
				s.Downed = v != 0
			case 4:
				s.Dead = v != 0
			case 18:
				s.MedicKitActive = v != 0
			case 23:
				s.CanGiveUp = v != 0
			}
		case 13, 15:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return s, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return s, err
			}
			f := math.Float64frombits(v)
			if field == 13 {
				s.ActionProgress = f
			} else {
				s.ReviveProgress = f
			}
		case 22:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			k, err := decodeMedicalKit(b)
			if err != nil {
				return s, err
			}
			s.Kits = append(s.Kits, k)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}
