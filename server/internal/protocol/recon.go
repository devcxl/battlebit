package protocol

import (
	"fmt"
	"math"
)

// Recon Air Drone action codes (T26 append-only message 34).
const (
	ReconActionDeploy   uint32 = 0
	ReconActionControl  uint32 = 1
	ReconActionDetonate uint32 = 2
	ReconActionRecall   uint32 = 3
)

// ReconCommand is a reliable client request for T26 Recon Air Drone:
// deploy, control (movement/yaw), manually detonate or recall.
//
// Protobuf fields (message type 34, C -> S):
//
//	1 action uint32 (0 deploy, 1 control, 2 detonate, 3 recall)
//	2 move_x double (-1..1 strafe)
//	3 move_z double (-1..1 forward, -1 = forward like ClientInput)
//	4 vertical double (-1..1 climb/descend)
//	5 yaw double (desired absolute yaw radians)
type ReconCommand struct {
	Action   uint32  `json:"action"`
	MoveX    float64 `json:"moveX"`
	MoveZ    float64 `json:"moveZ"`
	Vertical float64 `json:"vertical"`
	Yaw      float64 `json:"yaw"`
}

// DroneDetectionState is one enemy detected by an Air Drone scan pulse.
//
// Protobuf fields:
//
//	1 player_id uint32
//	2 team uint32
//	3 pos_x double
//	4 pos_y double
//	5 pos_z double
//	6 distance double
//	7 last_seen_tick uint32
type DroneDetectionState struct {
	PlayerID     uint32  `json:"playerId"`
	Team         uint32  `json:"team"`
	PosX         float64 `json:"posX"`
	PosY         float64 `json:"posY"`
	PosZ         float64 `json:"posZ"`
	Distance     float64 `json:"distance"`
	LastSeenTick uint32  `json:"lastSeenTick"`
}

// DroneState is one team-visible authoritative Air Drone.
//
// Protobuf fields:
//
//	1 id uint32
//	2 owner_id uint32
//	3 team uint32
//	4 pos_x double
//	5 pos_y double
//	6 pos_z double
//	7 yaw double
//	8 health uint32
//	9 max_health uint32
//	10 expire_ms uint32
//	11 repeated detected DroneDetectionState
type DroneState struct {
	ID        uint32                `json:"id"`
	OwnerID   uint32                `json:"ownerId"`
	Team      uint32                `json:"team"`
	PosX      float64               `json:"posX"`
	PosY      float64               `json:"posY"`
	PosZ      float64               `json:"posZ"`
	Yaw       float64               `json:"yaw"`
	Health    uint32                `json:"health"`
	MaxHealth uint32                `json:"maxHealth"`
	ExpireMs  uint32                `json:"expireMs"`
	Detected  []DroneDetectionState `json:"detected"`
}

// ReconState is the personalized T26 Recon state (message type 33, S -> C
// reliable). It drives the Air Drone HUD/team reporting and shows the Recon
// marker bonus derived from the shared recon.json config.
//
// Protobuf fields:
//
//	1 accepted bool
//	2 reason string
//	3 class_id string
//	4 drone_active bool (own drone)
//	5 drone_id uint32
//	6..8 drone_pos_x/y/z double
//	9 drone_yaw double
//	10 drone_health uint32
//	11 drone_max_health uint32
//	12 drone_expire_ms uint32
//	13 drone_cooldown double
//	14 drone_uses uint32
//	15 drone_max_uses uint32
//	16 drone_max_active uint32
//	17 drone_scan_radius double
//	18 drone_scan_enabled bool
//	19 drone_detonate_enabled bool
//	20 drone_auto_mark bool
//	21 repeated own_detected DroneDetectionState
//	22 marker_bonus bool
//	23 marker_ttl_multiplier double
//	24 marker_cooldown_multiplier double
//	25 marker_max_per_player uint32
//	26 marker_range_multiplier double
//	27 repeated drones DroneState (same-team visible, includes own)
type ReconState struct {
	Accepted                 bool                  `json:"accepted"`
	Reason                   string                `json:"reason"`
	ClassID                  string                `json:"classId"`
	DroneActive              bool                  `json:"droneActive"`
	DroneID                  uint32                `json:"droneId"`
	DroneX                   float64               `json:"droneX"`
	DroneY                   float64               `json:"droneY"`
	DroneZ                   float64               `json:"droneZ"`
	DroneYaw                 float64               `json:"droneYaw"`
	DroneHealth              uint32                `json:"droneHealth"`
	DroneMaxHealth           uint32                `json:"droneMaxHealth"`
	DroneExpireMs            uint32                `json:"droneExpireMs"`
	DroneCooldown            float64               `json:"droneCooldown"`
	DroneUses                uint32                `json:"droneUses"`
	DroneMaxUses             uint32                `json:"droneMaxUses"`
	DroneMaxActive           uint32                `json:"droneMaxActive"`
	DroneScanRadius          float64               `json:"droneScanRadius"`
	DroneScanEnabled         bool                  `json:"droneScanEnabled"`
	DroneDetonateEnabled     bool                  `json:"droneDetonateEnabled"`
	DroneAutoMark            bool                  `json:"droneAutoMark"`
	Detected                 []DroneDetectionState `json:"detected"`
	MarkerBonus              bool                  `json:"markerBonus"`
	MarkerTTLMultiplier      float64               `json:"markerTtlMultiplier"`
	MarkerCooldownMultiplier float64               `json:"markerCooldownMultiplier"`
	MarkerMaxPerPlayer       uint32                `json:"markerMaxPerPlayer"`
	MarkerRangeMultiplier    float64               `json:"markerRangeMultiplier"`
	Drones                   []DroneState          `json:"drones"`
}

// ValidateReconCommand rejects malformed/out-of-range recon inputs.
func ValidateReconCommand(cmd ReconCommand) error {
	switch cmd.Action {
	case ReconActionDeploy, ReconActionDetonate, ReconActionRecall:
		if math.IsNaN(cmd.MoveX) || math.IsInf(cmd.MoveX, 0) ||
			math.IsNaN(cmd.MoveZ) || math.IsInf(cmd.MoveZ, 0) ||
			math.IsNaN(cmd.Vertical) || math.IsInf(cmd.Vertical, 0) ||
			math.IsNaN(cmd.Yaw) || math.IsInf(cmd.Yaw, 0) {
			return fmt.Errorf("invalid recon command numbers")
		}
		return nil
	case ReconActionControl:
		for _, v := range []float64{cmd.MoveX, cmd.MoveZ, cmd.Vertical, cmd.Yaw} {
			if math.IsNaN(v) || math.IsInf(v, 0) {
				return fmt.Errorf("invalid recon control numbers")
			}
		}
		for _, v := range []float64{cmd.MoveX, cmd.MoveZ, cmd.Vertical} {
			if v < -1-1e-6 || v > 1+1e-6 {
				return fmt.Errorf("recon control axis out of range")
			}
		}
		return nil
	default:
		return fmt.Errorf("invalid recon action %d", cmd.Action)
	}
}

func encodeDroneDetection(d DroneDetectionState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, d.PlayerID)
	payload = appendUint32Field(payload, 2, d.Team)
	payload = appendDoubleField(payload, 3, d.PosX)
	payload = appendDoubleField(payload, 4, d.PosY)
	payload = appendDoubleField(payload, 5, d.PosZ)
	payload = appendDoubleField(payload, 6, d.Distance)
	payload = appendUint32Field(payload, 7, d.LastSeenTick)
	return payload
}

func decodeDroneDetection(data []byte) (DroneDetectionState, error) {
	var d DroneDetectionState
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return d, err
		}
		switch field {
		case 1, 2, 7:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return d, err
			}
			n, err := r.readVarint()
			if err != nil {
				return d, err
			}
			switch field {
			case 1:
				d.PlayerID = uint32(n)
			case 2:
				d.Team = uint32(n)
			case 7:
				d.LastSeenTick = uint32(n)
			}
		case 3, 4, 5, 6:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return d, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return d, err
			}
			f := math.Float64frombits(bits)
			switch field {
			case 3:
				d.PosX = f
			case 4:
				d.PosY = f
			case 5:
				d.PosZ = f
			case 6:
				d.Distance = f
			}
		default:
			if err := r.skip(wire); err != nil {
				return d, err
			}
		}
	}
	return d, nil
}

func encodeDroneState(s DroneState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, s.ID)
	payload = appendUint32Field(payload, 2, s.OwnerID)
	payload = appendUint32Field(payload, 3, s.Team)
	payload = appendDoubleField(payload, 4, s.PosX)
	payload = appendDoubleField(payload, 5, s.PosY)
	payload = appendDoubleField(payload, 6, s.PosZ)
	payload = appendDoubleField(payload, 7, s.Yaw)
	payload = appendUint32Field(payload, 8, s.Health)
	payload = appendUint32Field(payload, 9, s.MaxHealth)
	payload = appendUint32Field(payload, 10, s.ExpireMs)
	for _, d := range s.Detected {
		payload = appendMessageField(payload, 11, encodeDroneDetection(d))
	}
	return payload
}

func decodeDroneState(data []byte) (DroneState, error) {
	var s DroneState
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1, 2, 3, 8, 9, 10:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			n, err := r.readVarint()
			if err != nil {
				return s, err
			}
			u := uint32(n)
			switch field {
			case 1:
				s.ID = u
			case 2:
				s.OwnerID = u
			case 3:
				s.Team = u
			case 8:
				s.Health = u
			case 9:
				s.MaxHealth = u
			case 10:
				s.ExpireMs = u
			}
		case 4, 5, 6, 7:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return s, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return s, err
			}
			f := math.Float64frombits(bits)
			switch field {
			case 4:
				s.PosX = f
			case 5:
				s.PosY = f
			case 6:
				s.PosZ = f
			case 7:
				s.Yaw = f
			}
		case 11:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			d, err := decodeDroneDetection(b)
			if err != nil {
				return s, err
			}
			s.Detected = append(s.Detected, d)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

// EncodeReconCommand encodes a ReconCommand frame (including type byte).
func EncodeReconCommand(cmd ReconCommand) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, cmd.Action)
	payload = appendDoubleField(payload, 2, cmd.MoveX)
	payload = appendDoubleField(payload, 3, cmd.MoveZ)
	payload = appendDoubleField(payload, 4, cmd.Vertical)
	payload = appendDoubleField(payload, 5, cmd.Yaw)
	return frame(MessageReconCommand, payload)
}

// DecodeReconCommand decodes a ReconCommand frame.
func DecodeReconCommand(data []byte) (ReconCommand, error) {
	payload, err := unframe(data, MessageReconCommand)
	if err != nil {
		return ReconCommand{}, err
	}
	var cmd ReconCommand
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return cmd, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return cmd, err
			}
			n, err := r.readVarint()
			if err != nil {
				return cmd, err
			}
			cmd.Action = uint32(n)
		case 2, 3, 4, 5:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return cmd, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return cmd, err
			}
			f := math.Float64frombits(bits)
			switch field {
			case 2:
				cmd.MoveX = f
			case 3:
				cmd.MoveZ = f
			case 4:
				cmd.Vertical = f
			case 5:
				cmd.Yaw = f
			}
		default:
			if err := r.skip(wire); err != nil {
				return cmd, err
			}
		}
	}
	return cmd, nil
}

// EncodeReconState encodes a ReconState frame (including type byte).
func EncodeReconState(s ReconState) []byte {
	var payload []byte
	payload = appendBoolField(payload, 1, s.Accepted)
	payload = appendStringField(payload, 2, s.Reason)
	payload = appendStringField(payload, 3, s.ClassID)
	payload = appendBoolField(payload, 4, s.DroneActive)
	payload = appendUint32Field(payload, 5, s.DroneID)
	payload = appendDoubleField(payload, 6, s.DroneX)
	payload = appendDoubleField(payload, 7, s.DroneY)
	payload = appendDoubleField(payload, 8, s.DroneZ)
	payload = appendDoubleField(payload, 9, s.DroneYaw)
	payload = appendUint32Field(payload, 10, s.DroneHealth)
	payload = appendUint32Field(payload, 11, s.DroneMaxHealth)
	payload = appendUint32Field(payload, 12, s.DroneExpireMs)
	payload = appendDoubleField(payload, 13, s.DroneCooldown)
	payload = appendUint32Field(payload, 14, s.DroneUses)
	payload = appendUint32Field(payload, 15, s.DroneMaxUses)
	payload = appendUint32Field(payload, 16, s.DroneMaxActive)
	payload = appendDoubleField(payload, 17, s.DroneScanRadius)
	payload = appendBoolField(payload, 18, s.DroneScanEnabled)
	payload = appendBoolField(payload, 19, s.DroneDetonateEnabled)
	payload = appendBoolField(payload, 20, s.DroneAutoMark)
	for _, d := range s.Detected {
		payload = appendMessageField(payload, 21, encodeDroneDetection(d))
	}
	payload = appendBoolField(payload, 22, s.MarkerBonus)
	payload = appendDoubleField(payload, 23, s.MarkerTTLMultiplier)
	payload = appendDoubleField(payload, 24, s.MarkerCooldownMultiplier)
	payload = appendUint32Field(payload, 25, s.MarkerMaxPerPlayer)
	payload = appendDoubleField(payload, 26, s.MarkerRangeMultiplier)
	for _, d := range s.Drones {
		payload = appendMessageField(payload, 27, encodeDroneState(d))
	}
	return frame(MessageReconState, payload)
}

// DecodeReconState decodes a ReconState frame.
func DecodeReconState(data []byte) (ReconState, error) {
	payload, err := unframe(data, MessageReconState)
	if err != nil {
		return ReconState{}, err
	}
	var s ReconState
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1, 4, 18, 19, 20, 22:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			n, err := r.readVarint()
			if err != nil {
				return s, err
			}
			v := n != 0
			switch field {
			case 1:
				s.Accepted = v
			case 4:
				s.DroneActive = v
			case 18:
				s.DroneScanEnabled = v
			case 19:
				s.DroneDetonateEnabled = v
			case 20:
				s.DroneAutoMark = v
			case 22:
				s.MarkerBonus = v
			}
		case 2, 3:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			if field == 2 {
				s.Reason = string(b)
			} else {
				s.ClassID = string(b)
			}
		case 5, 10, 11, 12, 14, 15, 16, 25:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			n, err := r.readVarint()
			if err != nil {
				return s, err
			}
			u := uint32(n)
			switch field {
			case 5:
				s.DroneID = u
			case 10:
				s.DroneHealth = u
			case 11:
				s.DroneMaxHealth = u
			case 12:
				s.DroneExpireMs = u
			case 14:
				s.DroneUses = u
			case 15:
				s.DroneMaxUses = u
			case 16:
				s.DroneMaxActive = u
			case 25:
				s.MarkerMaxPerPlayer = u
			}
		case 6, 7, 8, 9, 13, 17, 23, 24, 26:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return s, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return s, err
			}
			f := math.Float64frombits(bits)
			switch field {
			case 6:
				s.DroneX = f
			case 7:
				s.DroneY = f
			case 8:
				s.DroneZ = f
			case 9:
				s.DroneYaw = f
			case 13:
				s.DroneCooldown = f
			case 17:
				s.DroneScanRadius = f
			case 23:
				s.MarkerTTLMultiplier = f
			case 24:
				s.MarkerCooldownMultiplier = f
			case 26:
				s.MarkerRangeMultiplier = f
			}
		case 21:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			d, err := decodeDroneDetection(b)
			if err != nil {
				return s, err
			}
			s.Detected = append(s.Detected, d)
		case 27:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			d, err := decodeDroneState(b)
			if err != nil {
				return s, err
			}
			s.Drones = append(s.Drones, d)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}
